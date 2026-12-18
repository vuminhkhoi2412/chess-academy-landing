// src/server/categories.ts
//
// Mục của bài đăng (Tin tức, Kiến thức, Giải đấu & Sự kiện...). Quản trị thêm, đổi tên, đổi thứ tự, xoá.
// `slug` sinh từ tên lúc tạo rồi giữ nguyên khi đổi tên, để địa chỉ /news?category=... đã chia sẻ không chết.

import { audit, type Actor } from "./auth.ts";
import type { Db } from "./db.ts";
import { CATEGORIES_POLICY } from "./policy.ts";
import { slugify } from "./posts.ts";

export class CategoryError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  position: number;
}

export interface CategoryWithCount extends Category {
  /** Số bài đã đăng. */
  published: number;
  /** Số bài kể cả nháp; xoá mục chỉ được khi bằng 0. */
  total: number;
}

type Row = Record<string, unknown>;

const toCategory = (r: Row): Category => ({
  id: Number(r.id),
  slug: r.slug as string,
  name: r.name as string,
  position: Number(r.position),
});

export async function listCategories(db: Db): Promise<Category[]> {
  const rows = await db.query("SELECT * FROM categories ORDER BY position, id");
  return rows.map(toCategory);
}

export async function getCategory(db: Db, id: number): Promise<Category | null> {
  const r = await db.queryOne("SELECT * FROM categories WHERE id = $1", [id]);
  return r ? toCategory(r) : null;
}

export async function getCategoryBySlug(db: Db, slug: string): Promise<Category | null> {
  const r = await db.queryOne("SELECT * FROM categories WHERE slug = $1", [slug]);
  return r ? toCategory(r) : null;
}

/** Mọi mục kèm số bài, theo thứ tự hiển thị. */
export async function listCategoriesWithCounts(db: Db): Promise<CategoryWithCount[]> {
  const rows = await db.query(
    `SELECT c.*,
            COUNT(p.id) AS total,
            COUNT(p.id) FILTER (WHERE p.status = 'published') AS published
       FROM categories c LEFT JOIN posts p ON p.category_id = c.id
      GROUP BY c.id ORDER BY c.position, c.id`,
  );
  return rows.map((r) => ({ ...toCategory(r), published: Number(r.published), total: Number(r.total) }));
}

/** Các mục đã có bài đăng, theo thứ tự hiển thị: quyết định menu, thanh lọc và khối tin hiện gì. */
export async function listPublishedCategories(db: Db): Promise<CategoryWithCount[]> {
  return (await listCategoriesWithCounts(db)).filter((category) => category.published > 0);
}

function cleanName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  if (name === "") throw new CategoryError("name", "Hãy nhập tên mục.");
  if (name.length > CATEGORIES_POLICY.nameMax)
    throw new CategoryError("name", `Tên mục tối đa ${CATEGORIES_POLICY.nameMax} ký tự (hiện ${name.length}).`);
  return name;
}

async function sameName(db: Db, name: string, exceptId = 0): Promise<boolean> {
  return (await listCategories(db)).some((c) => c.id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
}

export async function createCategory(db: Db, rawName: string, actor: Actor, now: number = Date.now()): Promise<Category> {
  const name = cleanName(rawName);
  if ((await listCategories(db)).length >= CATEGORIES_POLICY.maxCategories)
    throw new CategoryError("too_many", `Tối đa ${CATEGORIES_POLICY.maxCategories} mục. Hãy xoá hoặc gộp bớt một mục.`);
  if (await sameName(db, name)) throw new CategoryError("duplicate", "Đã có mục trùng tên này.");
  const base = slugify(name);
  let slug = base;
  for (let n = 2; await getCategoryBySlug(db, slug); n++) slug = `${base}-${n}`;
  const posRow = await db.queryOne<{ n: number | string }>("SELECT COALESCE(MAX(position), -1) + 1 AS n FROM categories");
  const position = Number(posRow?.n ?? 0);
  const inserted = await db.queryOne<{ id: number | string }>(
    "INSERT INTO categories (slug, name, position) VALUES ($1, $2, $3) RETURNING id",
    [slug, name, position],
  );
  const id = Number(inserted!.id);
  await audit(db, actor, "category_created", String(id), { name }, now);
  return (await getCategory(db, id))!;
}

export async function renameCategory(
  db: Db,
  id: number,
  rawName: string,
  actor: Actor,
  now: number = Date.now(),
): Promise<Category> {
  const before = await getCategory(db, id);
  if (!before) throw new CategoryError("not_found", "Mục không tồn tại.");
  const name = cleanName(rawName);
  if (await sameName(db, name, id)) throw new CategoryError("duplicate", "Đã có mục trùng tên này.");
  await db.query("UPDATE categories SET name = $1 WHERE id = $2", [name, id]);
  await audit(db, actor, "category_renamed", String(id), { from: before.name, to: name }, now);
  return (await getCategory(db, id))!;
}

/** Đổi chỗ với mục liền trước (-1) hoặc liền sau (+1). Ở đầu/cuối danh sách thì không làm gì. */
export async function moveCategory(
  db: Db,
  id: number,
  direction: -1 | 1,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const all = await listCategories(db);
  const index = all.findIndex((category) => category.id === id);
  if (index === -1) throw new CategoryError("not_found", "Mục không tồn tại.");
  if (!all[index + direction]) return;
  const order = all.map((category) => category.id);
  [order[index], order[index + direction]] = [order[index + direction], order[index]];
  for (let position = 0; position < order.length; position++) {
    await db.query("UPDATE categories SET position = $1 WHERE id = $2", [position, order[position]]);
  }
  await audit(
    db,
    actor,
    "category_moved",
    String(id),
    { name: all[index].name, direction: direction < 0 ? "lên" : "xuống" },
    now,
  );
}

/** Chỉ xoá được mục không còn bài nào (kể cả nháp): không để bài mất mục. Mục cuối cùng cũng không xoá được. */
export async function deleteCategory(db: Db, id: number, actor: Actor, now: number = Date.now()): Promise<void> {
  const category = (await listCategoriesWithCounts(db)).find((c) => c.id === id);
  if (!category) throw new CategoryError("not_found", "Mục không tồn tại.");
  if (category.total > 0)
    throw new CategoryError(
      "in_use",
      `Mục "${category.name}" còn ${category.total} bài. Hãy chuyển các bài sang mục khác trước khi xoá.`,
    );
  if ((await listCategories(db)).length <= 1) throw new CategoryError("last", "Phải còn ít nhất một mục.");
  await db.query("DELETE FROM categories WHERE id = $1", [id]);
  await audit(db, actor, "category_deleted", String(id), { name: category.name }, now);
}
