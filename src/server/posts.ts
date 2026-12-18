// src/server/posts.ts
//
// Bài đăng: nháp/đã đăng, ảnh đính kèm, và tách nội dung thành đoạn/tiêu đề mục để trang vẽ ra.

import { audit, type Actor } from "./auth.ts";
import type { Db } from "./db.ts";
import { POSTS_POLICY } from "./policy.ts";
import { htmlToText, sanitizeBody } from "./rich-text.ts";

export class PostError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Post {
  id: number;
  slug: string;
  title: string;
  summary: string;
  /** Mã mục (categories.slug), dùng trong địa chỉ ?category=. */
  category: string;
  /** Tên mục để hiển thị. */
  categoryName: string;
  /** HTML đã lọc nếu bodyFormat là "html"; văn bản thuần nếu là "text" (bài cũ). Hiển thị bằng `bodyHtml`. */
  body: string;
  bodyFormat: "text" | "html";
  status: "draft" | "published";
  publishedAt: number | null;
  createdAt: number;
  createdBy: string | null;
  updatedAt: number;
  updatedBy: string | null;
}

export interface PostImage {
  id: number;
  postId: number;
  file: string;
  caption: string;
  position: number;
}

export interface PostInput {
  title: string;
  summary: string;
  body: string;
  /** Mã mục (categories.slug). Không truyền: bài mới vào mục đầu tiên, bài đang sửa giữ mục hiện tại. */
  category?: string;
}

type Row = Record<string, unknown>;

// Mọi truy vấn bài đều nối bảng mục để có mã và tên mục; trigger đảm bảo bài nào cũng có mục.
const SELECT_POST = `SELECT p.*, c.slug AS category_slug, c.name AS category_name
  FROM posts p JOIN categories c ON c.id = p.category_id`;

function toPost(r: Row): Post {
  return {
    id: Number(r.id),
    slug: r.slug as string,
    title: r.title as string,
    summary: r.summary as string,
    category: r.category_slug as string,
    categoryName: r.category_name as string,
    body: r.body as string,
    bodyFormat: (r.body_format as "text" | "html") ?? "text",
    status: r.status as Post["status"],
    publishedAt: r.published_at === null || r.published_at === undefined ? null : Number(r.published_at),
    createdAt: Number(r.created_at),
    createdBy: (r.created_by as string | null) ?? null,
    updatedAt: Number(r.updated_at),
    updatedBy: (r.updated_by as string | null) ?? null,
  };
}

/** "Giải cờ vua mùa hè 2026!" → "giai-co-vua-mua-he-2026". */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return slug || "bai-viet";
}

async function uniqueSlug(db: Db, title: string): Promise<string> {
  const base = slugify(title);
  let slug = base;
  for (let n = 2; await db.queryOne("SELECT 1 FROM posts WHERE slug = $1", [slug]); n++) slug = `${base}-${n}`;
  return slug;
}

/** Mã mục → id; không truyền mã thì lấy mục đầu tiên. Mã lạ (hoặc mục đã bị xoá) là lỗi người nhập. */
async function categoryId(db: Db, slug: string | undefined): Promise<number> {
  const row =
    slug === undefined
      ? await db.queryOne<{ id: number | string }>("SELECT id FROM categories ORDER BY position, id LIMIT 1")
      : await db.queryOne<{ id: number | string }>("SELECT id FROM categories WHERE slug = $1", [slug]);
  if (!row) throw new PostError("category", "Hãy chọn mục cho bài viết.");
  return Number(row.id);
}

function clean(input: PostInput): PostInput {
  const category = input.category;
  const title = input.title.replace(/\s+/g, " ").trim();
  const summary = input.summary.replace(/\s+/g, " ").trim();
  // Nội dung luôn là HTML từ trình soạn thảo, đã lọc: chỉ giữ thẻ/thuộc tính cho phép.
  const body = sanitizeBody(input.body.replace(/\r\n?/g, "\n"));
  if (title === "") throw new PostError("title", "Hãy nhập tiêu đề bài viết.");
  if (title.length > POSTS_POLICY.titleMax)
    throw new PostError("title", `Tiêu đề tối đa ${POSTS_POLICY.titleMax} ký tự (hiện ${title.length}).`);
  if (summary.length > POSTS_POLICY.summaryMax)
    throw new PostError("summary", `Tóm tắt tối đa ${POSTS_POLICY.summaryMax} ký tự (hiện ${summary.length}).`);
  const textLength = htmlToText(body).length;
  if (textLength > POSTS_POLICY.bodyMax)
    throw new PostError("body", `Nội dung tối đa ${POSTS_POLICY.bodyMax} ký tự (hiện ${textLength}).`);
  if (body.length > POSTS_POLICY.bodyHtmlMax) throw new PostError("body", "Nội dung quá dài.");
  return { title, summary, body, category };
}

export async function createPost(db: Db, input: PostInput, actor: Actor, now: number = Date.now()): Promise<Post> {
  const v = clean(input);
  const categoryRef = await categoryId(db, v.category);
  const slug = await uniqueSlug(db, v.title);
  const inserted = await db.queryOne<{ id: number | string }>(
    `INSERT INTO posts (slug, title, summary, category_id, body, body_format, status, created_at, created_by, updated_at, updated_by)
     VALUES ($1, $2, $3, $4, $5, 'html', 'draft', $6, $7, $8, $9) RETURNING id`,
    [slug, v.title, v.summary, categoryRef, v.body, now, actor.username, now, actor.username],
  );
  const id = Number(inserted!.id);
  await audit(db, actor, "post_created", String(id), { title: v.title }, now);
  return (await getPostById(db, id))!;
}

/** Đường dẫn (slug) giữ nguyên khi sửa tiêu đề, để link đã chia sẻ không chết. */
export async function updatePost(
  db: Db,
  id: number,
  input: PostInput,
  actor: Actor,
  now: number = Date.now(),
): Promise<Post> {
  const v = clean(input);
  const existing = await getPostById(db, id);
  if (!existing) throw new PostError("not_found", "Bài viết không tồn tại.");
  // Không truyền mục khi sửa thì giữ mục hiện tại.
  const categoryRef = await categoryId(db, v.category ?? existing.category);
  await db.query(
    "UPDATE posts SET title=$1, summary=$2, category_id=$3, body=$4, body_format='html', updated_at=$5, updated_by=$6 WHERE id=$7",
    [v.title, v.summary, categoryRef, v.body, now, actor.username, id],
  );
  await audit(db, actor, "post_updated", String(id), { title: v.title }, now);
  return (await getPostById(db, id))!;
}

/**
 * Đăng bài cần có nội dung; bài có ảnh còn cần người đăng xác nhận đã được phụ huynh đồng ý cho đăng ảnh
 * các bé (`photoConsent`). Giờ đăng giữ nguyên nếu đã từng đăng.
 */
export async function setPublished(
  db: Db,
  id: number,
  published: boolean,
  actor: Actor,
  now: number = Date.now(),
  photoConsent = false,
): Promise<void> {
  const post = await getPostById(db, id);
  if (!post) throw new PostError("not_found", "Bài viết không tồn tại.");
  if (published && bodyText(post) === "") throw new PostError("empty", "Bài viết chưa có nội dung nên chưa thể đăng.");
  const hasImages = (await listImages(db, id)).length > 0;
  if (published && hasImages && !photoConsent)
    throw new PostError("consent", "Hãy tích xác nhận đã được phụ huynh đồng ý cho đăng ảnh các bé trước khi đăng.");
  await db.query(
    "UPDATE posts SET status=$1, published_at=COALESCE(published_at, $2), updated_at=$3, updated_by=$4 WHERE id=$5",
    [published ? "published" : "draft", published ? now : null, now, actor.username, id],
  );
  await audit(
    db,
    actor,
    published ? "post_published" : "post_unpublished",
    String(id),
    {
      title: post.title,
      ...(published && hasImages ? { photoConsent: true } : {}),
    },
    now,
  );
}

/** Trả về danh sách file ảnh đã gỡ khỏi DB để nơi gọi xoá file thật. */
export async function deletePost(db: Db, id: number, actor: Actor, now: number = Date.now()): Promise<string[]> {
  const post = await getPostById(db, id);
  if (!post) throw new PostError("not_found", "Bài viết không tồn tại.");
  const files = (await listImages(db, id)).map((image) => image.file);
  await db.query("DELETE FROM posts WHERE id = $1", [id]);
  await audit(db, actor, "post_deleted", String(id), { title: post.title }, now);
  return files;
}

export async function getPostById(db: Db, id: number): Promise<Post | null> {
  const r = await db.queryOne(`${SELECT_POST} WHERE p.id = $1`, [id]);
  return r ? toPost(r) : null;
}

/** Chỉ bài đã đăng; nháp trả về null để địa chỉ công khai không lộ bài chưa xong. */
export async function getPublishedBySlug(db: Db, slug: string): Promise<Post | null> {
  const r = await db.queryOne(`${SELECT_POST} WHERE p.slug = $1 AND p.status = 'published'`, [slug]);
  return r ? toPost(r) : null;
}

export async function listPosts(db: Db): Promise<Post[]> {
  const rows = await db.query(`${SELECT_POST} ORDER BY p.updated_at DESC, p.id DESC`);
  return rows.map(toPost);
}

/** Bài đã đăng, mới nhất trước; truyền mã mục `category` để chỉ lấy một mục. */
export async function listPublished(
  db: Db,
  page = 1,
  perPage = POSTS_POLICY.perPage,
  category?: string,
): Promise<Post[]> {
  const offset = (Math.max(1, page) - 1) * perPage;
  const rows = category
    ? await db.query(
        `${SELECT_POST} WHERE p.status='published' AND c.slug=$1 ORDER BY p.published_at DESC, p.id DESC LIMIT $2 OFFSET $3`,
        [category, perPage, offset],
      )
    : await db.query(
        `${SELECT_POST} WHERE p.status='published' ORDER BY p.published_at DESC, p.id DESC LIMIT $1 OFFSET $2`,
        [perPage, offset],
      );
  return rows.map(toPost);
}

export async function countPublished(db: Db, category?: string): Promise<number> {
  const row = category
    ? await db.queryOne<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM posts p JOIN categories c ON c.id = p.category_id WHERE p.status='published' AND c.slug=$1",
        [category],
      )
    : await db.queryOne<{ n: number | string }>("SELECT COUNT(*) AS n FROM posts WHERE status='published'");
  return Number(row?.n ?? 0);
}

// ---------- Ảnh ----------

function toImage(r: Row): PostImage {
  return {
    id: Number(r.id),
    postId: Number(r.post_id),
    file: r.file as string,
    caption: r.caption as string,
    position: Number(r.position),
  };
}

export async function listImages(db: Db, postId: number): Promise<PostImage[]> {
  const rows = await db.query("SELECT * FROM post_images WHERE post_id = $1 ORDER BY position, id", [postId]);
  return rows.map(toImage);
}

export async function addImage(
  db: Db,
  postId: number,
  file: string,
  caption: string,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  if (!(await getPostById(db, postId))) throw new PostError("not_found", "Bài viết không tồn tại.");
  const existing = await listImages(db, postId);
  if (existing.length >= POSTS_POLICY.maxImages)
    throw new PostError("too_many_images", `Mỗi bài tối đa ${POSTS_POLICY.maxImages} ảnh.`);
  const text = caption.replace(/\s+/g, " ").trim().slice(0, POSTS_POLICY.captionMax);
  const position = existing.length === 0 ? 0 : existing[existing.length - 1].position + 1;
  await db.query("INSERT INTO post_images (post_id, file, caption, position) VALUES ($1, $2, $3, $4)", [
    postId,
    file,
    text,
    position,
  ]);
  await db.query("UPDATE posts SET updated_at=$1, updated_by=$2 WHERE id=$3", [now, actor.username, postId]);
  await audit(db, actor, "post_image_added", String(postId), { file }, now);
}

/** Trả về tên file đã gỡ (hoặc null nếu không có) để nơi gọi xoá file thật. */
export async function removeImage(
  db: Db,
  postId: number,
  imageId: number,
  actor: Actor,
  now: number = Date.now(),
): Promise<string | null> {
  const r = await db.queryOne("SELECT * FROM post_images WHERE id = $1 AND post_id = $2", [imageId, postId]);
  if (!r) return null;
  const image = toImage(r);
  await db.query("DELETE FROM post_images WHERE id = $1", [imageId]);
  await db.query("UPDATE posts SET updated_at=$1, updated_by=$2 WHERE id=$3", [now, actor.username, postId]);
  await audit(db, actor, "post_image_removed", String(postId), { file: image.file }, now);
  return image.file;
}

/** Đưa ảnh lên làm ảnh bìa (vị trí đầu). */
export async function setCover(
  db: Db,
  postId: number,
  imageId: number,
  actor: Actor,
  now: number = Date.now(),
): Promise<void> {
  const images = await listImages(db, postId);
  const chosen = images.find((image) => image.id === imageId);
  if (!chosen) throw new PostError("not_found", "Ảnh không thuộc bài viết này.");
  const ordered = [chosen, ...images.filter((image) => image.id !== imageId)];
  for (let index = 0; index < ordered.length; index++) {
    await db.query("UPDATE post_images SET position = $1 WHERE id = $2", [index, ordered[index].id]);
  }
  await db.query("UPDATE posts SET updated_at=$1, updated_by=$2 WHERE id=$3", [now, actor.username, postId]);
  await audit(db, actor, "post_cover_set", String(postId), { image: imageId }, now);
}

// ---------- Hiển thị ----------

export type Block = { kind: "h2"; text: string } | { kind: "p"; text: string };

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Tách văn bản thuần (bài cũ) thành các khối: dòng trống = đoạn mới, "## " đầu dòng = tiêu đề mục. */
export function parseBody(body: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of body.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    if (lines.length === 0) continue;
    let paragraph: string[] = [];
    const flush = () => {
      if (paragraph.length) blocks.push({ kind: "p", text: paragraph.join(" ") });
      paragraph = [];
    };
    for (const line of lines) {
      if (line.startsWith("## ") && line.slice(3).trim() !== "") {
        flush();
        blocks.push({ kind: "h2", text: line.slice(3).trim() });
      } else paragraph.push(line);
    }
    flush();
  }
  return blocks;
}

/**
 * HTML an toàn để hiển thị hoặc nạp vào trình soạn thảo. Bài cũ (văn bản thuần) được đổi sang HTML
 * với mọi ký tự được thoát; bài HTML được lọc lại một lần nữa phòng khi dữ liệu bị sửa ngoài ứng dụng.
 */
export function bodyHtml(post: Pick<Post, "body" | "bodyFormat">): string {
  if (post.bodyFormat === "html") return sanitizeBody(post.body);
  return parseBody(post.body)
    .map((block) => (block.kind === "h2" ? `<h2>${escapeHtml(block.text)}</h2>` : `<p>${escapeHtml(block.text)}</p>`))
    .join("");
}

/** Chữ thuần của bài, dùng làm tóm tắt dự phòng và kiểm tra bài rỗng. */
export function bodyText(post: Pick<Post, "body" | "bodyFormat">): string {
  return htmlToText(bodyHtml(post));
}
