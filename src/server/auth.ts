// src/server/auth.ts
//
// Tài khoản, phiên đăng nhập, chống dò mật khẩu và nhật ký thay đổi của trang quản trị.
// Chỉ dùng cú pháp TypeScript "xoá kiểu được" (không enum) để `node --test` chạy thẳng.
// Mọi hàm nhận `db` và `now` làm tham số để test được mà không cần đồng hồ thật.

import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db, Queryable } from "./db.ts";
import { AUTH_POLICY } from "./policy.ts";

export type Role = "admin" | "editor";

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
}

export interface UserRow extends SessionUser {
  active: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

export class AuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ---------- Mật khẩu ----------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Tên đăng nhập không tồn tại vẫn phải tốn thời gian băm như tên có thật,
// nếu không kẻ dò đoán được tên nào có tài khoản qua độ trễ.
let dummyHash: string | undefined;
function burnPasswordTime(password: string): void {
  dummyHash ??= hashPassword("khong-ai-biet-mat-khau-nay");
  verifyPassword(password, dummyHash);
}

export function checkPasswordStrength(password: string): string | null {
  if (password.length < AUTH_POLICY.minPasswordLength) {
    return `Mật khẩu cần ít nhất ${AUTH_POLICY.minPasswordLength} ký tự.`;
  }
  return null;
}

const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

// ---------- Nhật ký ----------

export interface Actor {
  id: number | null;
  username: string | null;
}

export async function audit(
  db: Queryable,
  actor: Actor | null,
  action: string,
  target: string | null = null,
  detail: Record<string, unknown> | null = null,
  now: number = Date.now(),
): Promise<void> {
  await db.query(
    "INSERT INTO audit_log (at, user_id, username, action, target, detail) VALUES ($1, $2, $3, $4, $5, $6)",
    [now, actor?.id ?? null, actor?.username ?? null, action, target, detail ? JSON.stringify(detail) : null],
  );
}

export interface AuditRow {
  id: number;
  at: number;
  username: string | null;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
}

export async function listAudit(db: Db, limit = 200): Promise<AuditRow[]> {
  const rows = await db.query<{
    id: number | string;
    at: number | string;
    username: string | null;
    action: string;
    target: string | null;
    detail: string | null;
  }>("SELECT id, at, username, action, target, detail FROM audit_log ORDER BY id DESC LIMIT $1", [limit]);
  return rows.map((row) => ({
    id: Number(row.id),
    at: Number(row.at),
    username: row.username,
    action: row.action,
    target: row.target,
    detail: row.detail ? JSON.parse(row.detail) : null,
  }));
}

// ---------- Tài khoản ----------

interface RawUser extends Record<string, unknown> {
  id: number | string;
  username: string;
  display_name: string;
  role: Role;
  active: number;
  created_at: number | string;
  last_login_at: number | string | null;
}

const toUserRow = (row: RawUser): UserRow => ({
  id: Number(row.id),
  username: row.username,
  displayName: row.display_name,
  role: row.role,
  active: Number(row.active) === 1,
  createdAt: Number(row.created_at),
  lastLoginAt: row.last_login_at === null ? null : Number(row.last_login_at),
});

export async function listUsers(db: Db): Promise<UserRow[]> {
  const rows = await db.query<RawUser>(
    "SELECT id, username, display_name, role, active, created_at, last_login_at FROM users ORDER BY role, username",
  );
  return rows.map(toUserRow);
}

export async function countUsers(db: Db): Promise<number> {
  const row = await db.queryOne<{ n: number | string }>("SELECT COUNT(*) AS n FROM users");
  return Number(row?.n ?? 0);
}

async function countOtherActiveAdmins(db: Db, exceptUserId: number): Promise<number> {
  const row = await db.queryOne<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> $1",
    [exceptUserId],
  );
  return Number(row?.n ?? 0);
}

export interface NewUser {
  username: string;
  displayName: string;
  password: string;
  role: Role;
}

export async function createUser(db: Db, input: NewUser, actor: Actor | null, now: number = Date.now()): Promise<number> {
  const username = normalizeUsername(input.username);
  const displayName = input.displayName.trim();
  if (!USERNAME_PATTERN.test(username)) {
    throw new AuthError("username", "Tên đăng nhập gồm 3–32 ký tự: chữ thường, số, dấu chấm, gạch ngang hoặc gạch dưới.");
  }
  if (displayName === "") throw new AuthError("display_name", "Cần nhập tên hiển thị.");
  if (input.role !== "admin" && input.role !== "editor") throw new AuthError("role", "Quyền không hợp lệ.");
  const weak = checkPasswordStrength(input.password);
  if (weak) throw new AuthError("password", weak);
  if (await db.queryOne("SELECT 1 FROM users WHERE LOWER(username) = $1", [username])) {
    throw new AuthError("exists", "Tên đăng nhập này đã có người dùng.");
  }
  const inserted = await db.queryOne<{ id: number | string }>(
    "INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [username, displayName, hashPassword(input.password), input.role, now],
  );
  const id = Number(inserted!.id);
  await audit(db, actor, "user_created", username, { role: input.role }, now);
  return id;
}

export async function resetPassword(
  db: Db,
  userId: number,
  password: string,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const weak = checkPasswordStrength(password);
  if (weak) throw new AuthError("password", weak);
  const user = await db.queryOne<{ username: string }>("SELECT username FROM users WHERE id = $1", [userId]);
  if (!user) throw new AuthError("not_found", "Không tìm thấy tài khoản.");
  await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(password), userId]);
  // Đổi mật khẩu thì mọi thiết bị đang đăng nhập bằng mật khẩu cũ phải đăng nhập lại.
  await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  await audit(db, actor, "password_reset", user.username, null, now);
}

// Luôn còn ít nhất một quản trị đang hoạt động, nếu không không ai vào được trang này nữa.
export async function setActive(
  db: Db,
  userId: number,
  active: boolean,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const user = await db.queryOne<{ username: string; role: Role }>("SELECT username, role FROM users WHERE id = $1", [
    userId,
  ]);
  if (!user) throw new AuthError("not_found", "Không tìm thấy tài khoản.");
  if (!active && user.role === "admin" && (await countOtherActiveAdmins(db, userId)) === 0) {
    throw new AuthError("last_admin", "Đây là quản trị cuối cùng đang hoạt động, không thể khoá.");
  }
  await db.query("UPDATE users SET active = $1 WHERE id = $2", [active ? 1 : 0, userId]);
  if (!active) await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  await audit(db, actor, active ? "user_activated" : "user_deactivated", user.username, null, now);
}

export async function setRole(
  db: Db,
  userId: number,
  role: Role,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const user = await db.queryOne<{ username: string; role: Role }>("SELECT username, role FROM users WHERE id = $1", [
    userId,
  ]);
  if (!user) throw new AuthError("not_found", "Không tìm thấy tài khoản.");
  if (user.role === "admin" && role !== "admin" && (await countOtherActiveAdmins(db, userId)) === 0) {
    throw new AuthError("last_admin", "Đây là quản trị cuối cùng đang hoạt động, không thể hạ quyền.");
  }
  await db.query("UPDATE users SET role = $1 WHERE id = $2", [role, userId]);
  await audit(db, actor, "role_changed", user.username, { from: user.role, to: role }, now);
}

// ---------- Đăng nhập và phiên ----------

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export type LoginResult =
  | { ok: true; token: string; expiresAt: number; user: SessionUser }
  | { ok: false; reason: "invalid" | "locked" };

export async function login(
  db: Db,
  input: { username: string; password: string; ip: string },
  now: number = Date.now(),
): Promise<LoginResult> {
  const username = normalizeUsername(input.username);
  const windowStart = now - AUTH_POLICY.lockoutMinutes * 60_000;

  const failuresFor = async (column: "username" | "ip", value: string) => {
    const row = await db.queryOne<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM login_failures WHERE ${column} = $1 AND at > $2`,
      [value, windowStart],
    );
    return Number(row?.n ?? 0);
  };

  if (
    (await failuresFor("username", username)) >= AUTH_POLICY.maxFailuresPerUsername ||
    (await failuresFor("ip", input.ip)) >= AUTH_POLICY.maxFailuresPerIp
  ) {
    return { ok: false, reason: "locked" };
  }

  const row = await db.queryOne<{
    id: number | string;
    username: string;
    display_name: string;
    password_hash: string;
    role: Role;
    active: number;
  }>("SELECT id, username, display_name, password_hash, role, active FROM users WHERE LOWER(username) = $1", [
    username,
  ]);

  const valid = row ? verifyPassword(input.password, row.password_hash) : (burnPasswordTime(input.password), false);

  if (!row || !valid || Number(row.active) !== 1) {
    await db.query("INSERT INTO login_failures (username, ip, at) VALUES ($1, $2, $3)", [username, input.ip, now]);
    await audit(db, { id: null, username }, "login_failed", null, { ip: input.ip }, now);
    return { ok: false, reason: "invalid" };
  }

  const userId = Number(row.id);
  await db.query("DELETE FROM login_failures WHERE username = $1", [username]);
  await db.query("DELETE FROM login_failures WHERE at <= $1", [windowStart]);
  await db.query("DELETE FROM sessions WHERE expires_at <= $1", [now]);

  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + AUTH_POLICY.sessionHours * 3_600_000;
  await db.query("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)", [
    sha256(token),
    userId,
    now,
    expiresAt,
  ]);
  await db.query("UPDATE users SET last_login_at = $1 WHERE id = $2", [now, userId]);

  const user: SessionUser = { id: userId, username: row.username, displayName: row.display_name, role: row.role };
  await audit(db, user, "login", null, { ip: input.ip }, now);
  return { ok: true, token, expiresAt, user };
}

// Trong DB chỉ lưu băm của mã phiên: lộ DB cũng không dùng lại được cookie.
export async function getSessionUser(db: Db, token: string, now: number = Date.now()): Promise<SessionUser | null> {
  if (!token) return null;
  const row = await db.queryOne<{ id: number | string; username: string; display_name: string; role: Role }>(
    `SELECT u.id, u.username, u.display_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > $2 AND u.active = 1`,
    [sha256(token), now],
  );
  return row ? { id: Number(row.id), username: row.username, displayName: row.display_name, role: row.role } : null;
}

export async function logout(db: Db, token: string, actor: Actor | null, now: number = Date.now()): Promise<void> {
  await db.query("DELETE FROM sessions WHERE id = $1", [sha256(token)]);
  if (actor) await audit(db, actor, "logout", null, null, now);
}
