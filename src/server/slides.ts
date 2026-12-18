// src/server/slides.ts
//
// Slide của banner trang chủ: ảnh, kiểu hiển thị (ảnh học viên / banner có sẵn chữ), mô tả ảnh, liên kết, thứ tự, bật/tắt.
// Mọi thay đổi ghi vào nhật ký. Ảnh đã được xử lý ở uploads.ts; ở đây chỉ nhận tên file.

import { audit, type Actor } from "./auth.ts";
import type { Db } from "./db.ts";
import { SLIDES_POLICY } from "./policy.ts";

export class SlideError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** photo: ảnh học viên trong hero mặc định (giữ chữ, nút, hoạ tiết). poster: banner đã có chữ in trên ảnh. */
export type SlideLayout = "photo" | "poster";
export const SLIDE_LAYOUTS: readonly SlideLayout[] = ["photo", "poster"];

export interface Slide {
  id: number;
  file: string;
  layout: SlideLayout;
  link: string;
  alt: string;
  position: number;
  enabled: boolean;
  updatedAt: number;
  updatedBy: string | null;
}

export interface SlideInput {
  layout: string;
  link: string;
  alt: string;
}

type Row = Record<string, unknown>;

const toSlide = (r: Row): Slide => ({
  id: Number(r.id),
  file: r.file as string,
  layout: r.layout as SlideLayout,
  link: r.link as string,
  alt: r.alt as string,
  position: Number(r.position),
  enabled: Number(r.enabled) === 1,
  updatedAt: Number(r.updated_at),
  updatedBy: (r.updated_by as string | null) ?? null,
});

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Liên kết rỗng, đường dẫn trong site ("/news") hoặc địa chỉ https. Chặn "//", "javascript:", "http:". */
export function isSafeLink(link: string): boolean {
  return (
    link === "" ||
    (/^\/(?!\/)\S*$/.test(link) && link.length <= SLIDES_POLICY.linkMax) ||
    (/^https:\/\/\S+$/.test(link) && link.length <= SLIDES_POLICY.linkMax)
  );
}

function clean(input: SlideInput): SlideInput {
  const v = { layout: input.layout, link: input.link.trim(), alt: squash(input.alt) };
  if (!SLIDE_LAYOUTS.includes(v.layout as SlideLayout)) throw new SlideError("layout", "Kiểu hiển thị không hợp lệ.");
  if (v.alt === "")
    throw new SlideError(
      "alt",
      "Cần mô tả ảnh, để người dùng đọc màn hình biết ảnh nói gì (với banner có sẵn chữ, chép lại chữ in trên ảnh).",
    );
  if (v.alt.length > SLIDES_POLICY.altMax)
    throw new SlideError("alt", `Mô tả ảnh tối đa ${SLIDES_POLICY.altMax} ký tự (hiện ${v.alt.length}).`);
  if (!isSafeLink(v.link))
    throw new SlideError("link", 'Liên kết phải bắt đầu bằng "/" (trang trong site, ví dụ /news) hoặc "https://".');
  return v;
}

export async function listSlides(db: Db): Promise<Slide[]> {
  const rows = await db.query("SELECT * FROM slides ORDER BY position, id");
  return rows.map(toSlide);
}

/** Slide đang bật, theo thứ tự hiển thị. */
export async function listEnabledSlides(db: Db): Promise<Slide[]> {
  const rows = await db.query("SELECT * FROM slides WHERE enabled = 1 ORDER BY position, id");
  return rows.map(toSlide);
}

export async function getSlide(db: Db, id: number): Promise<Slide | null> {
  const r = await db.queryOne("SELECT * FROM slides WHERE id = $1", [id]);
  return r ? toSlide(r) : null;
}

export async function createSlide(
  db: Db,
  file: string,
  input: SlideInput,
  actor: Actor,
  now: number = Date.now(),
): Promise<Slide> {
  const v = clean(input);
  const all = await listSlides(db);
  if (all.length >= SLIDES_POLICY.maxSlides)
    throw new SlideError("too_many", `Tối đa ${SLIDES_POLICY.maxSlides} slide. Hãy xoá bớt một slide cũ trước.`);
  const position = all.length === 0 ? 0 : all[all.length - 1].position + 1;
  const inserted = await db.queryOne<{ id: number | string }>(
    "INSERT INTO slides (file, layout, link, alt, position, enabled, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5, 1, $6, $7) RETURNING id",
    [file, v.layout, v.link, v.alt, position, now, actor.username],
  );
  const id = Number(inserted!.id);
  await audit(db, actor, "slide_created", String(id), { layout: v.layout, alt: v.alt }, now);
  return (await getSlide(db, id))!;
}

export async function updateSlide(
  db: Db,
  id: number,
  input: SlideInput,
  actor: Actor,
  now: number = Date.now(),
): Promise<Slide> {
  const v = clean(input);
  if (!(await getSlide(db, id))) throw new SlideError("not_found", "Slide không tồn tại.");
  await db.query("UPDATE slides SET layout=$1, link=$2, alt=$3, updated_at=$4, updated_by=$5 WHERE id=$6", [
    v.layout,
    v.link,
    v.alt,
    now,
    actor.username,
    id,
  ]);
  await audit(db, actor, "slide_updated", String(id), { layout: v.layout, alt: v.alt }, now);
  return (await getSlide(db, id))!;
}

export async function setSlideEnabled(
  db: Db,
  id: number,
  enabled: boolean,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const slide = await getSlide(db, id);
  if (!slide) throw new SlideError("not_found", "Slide không tồn tại.");
  await db.query("UPDATE slides SET enabled=$1, updated_at=$2, updated_by=$3 WHERE id=$4", [
    enabled ? 1 : 0,
    now,
    actor.username,
    id,
  ]);
  await audit(db, actor, enabled ? "slide_enabled" : "slide_disabled", String(id), { alt: slide.alt }, now);
}

/** Đổi chỗ với slide liền trước (-1) hoặc liền sau (+1). Ở đầu/cuối danh sách thì không làm gì. */
export async function moveSlide(
  db: Db,
  id: number,
  direction: -1 | 1,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const all = await listSlides(db);
  const index = all.findIndex((slide) => slide.id === id);
  if (index === -1) throw new SlideError("not_found", "Slide không tồn tại.");
  const other = all[index + direction];
  if (!other) return;
  // Gán lại vị trí liên tục 0..n-1 để thứ tự không bao giờ trùng.
  const order = all.map((slide) => slide.id);
  [order[index], order[index + direction]] = [order[index + direction], order[index]];
  for (let position = 0; position < order.length; position++) {
    await db.query("UPDATE slides SET position = $1 WHERE id = $2", [position, order[position]]);
  }
  await db.query("UPDATE slides SET updated_at=$1, updated_by=$2 WHERE id=$3", [now, actor.username, id]);
  await audit(db, actor, "slide_moved", String(id), { direction: direction < 0 ? "lên" : "xuống" }, now);
}

/** Trả về tên file ảnh đã gỡ khỏi DB để nơi gọi xoá file thật. */
export async function deleteSlide(db: Db, id: number, actor: Actor, now: number = Date.now()): Promise<string> {
  const slide = await getSlide(db, id);
  if (!slide) throw new SlideError("not_found", "Slide không tồn tại.");
  await db.query("DELETE FROM slides WHERE id = $1", [id]);
  await audit(db, actor, "slide_deleted", String(id), { alt: slide.alt }, now);
  return slide.file;
}
