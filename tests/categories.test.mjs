// tests/categories.test.mjs
// Chạy: npm test
// Khóa hành vi mục bài đăng: mục có sẵn, thêm/đổi tên/đổi thứ tự/xoá.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../src/server/db.ts";
import { listAudit } from "../src/server/auth.ts";
import { CATEGORIES_POLICY } from "../src/server/policy.ts";
import {
  CategoryError,
  createCategory,
  deleteCategory,
  getCategoryBySlug,
  listCategories,
  listCategoriesWithCounts,
  listPublishedCategories,
  moveCategory,
  renameCategory,
} from "../src/server/categories.ts";
import { createPost, getPostById, listPublished, setPublished, updatePost } from "../src/server/posts.ts";

const actor = { id: 1, username: "admin" };
const T0 = 1_800_000_000_000;
const base = { summary: "", body: "Nội dung" };
const code = (fn) => (e) => e instanceof CategoryError && e.code === fn;

test("DB mới có năm mục theo thứ tự, mã cũ news/knowledge được giữ", async () => {
  const db = await openMemoryDb();
  assert.deepEqual(
    (await listCategories(db)).map((c) => c.slug),
    ["news", "knowledge", "events", "stories", "parents"],
  );
  assert.equal((await getCategoryBySlug(db, "news")).name, "Tin tức");
});

test("thêm mục: slug sinh từ tên, trùng tên bị chặn, tên rỗng hoặc quá dài bị chặn", async () => {
  const db = await openMemoryDb();
  const made = await createCategory(db, "  Cờ vua   nâng cao ", actor, T0);
  assert.equal(made.name, "Cờ vua nâng cao");
  assert.equal(made.slug, "co-vua-nang-cao");
  assert.equal(made.position, 5);
  await assert.rejects(() => createCategory(db, "cờ vua NÂNG CAO", actor), code("duplicate"));
  await assert.rejects(() => createCategory(db, "   ", actor), code("name"));
  await assert.rejects(() => createCategory(db, "x".repeat(CATEGORIES_POLICY.nameMax + 1), actor), code("name"));
  // Hai tên khác nhau cho cùng slug thì slug được thêm số, không đè lên nhau.
  assert.equal((await createCategory(db, "Cờ-vua nâng cao!", actor)).slug, "co-vua-nang-cao-2");
});

test("quá số mục tối đa thì không thêm được", async () => {
  const db = await openMemoryDb();
  for (let n = (await listCategories(db)).length; n < CATEGORIES_POLICY.maxCategories; n++)
    await createCategory(db, `Mục ${n}`, actor);
  await assert.rejects(() => createCategory(db, "Mục thừa", actor), code("too_many"));
});

test("đổi tên giữ nguyên slug để liên kết cũ còn dùng được", async () => {
  const db = await openMemoryDb();
  const knowledge = await getCategoryBySlug(db, "knowledge");
  await renameCategory(db, knowledge.id, "Góc học tập", actor, T0);
  assert.equal((await getCategoryBySlug(db, "knowledge")).name, "Góc học tập");
  const post = await createPost(db, { ...base, title: "Bài A", category: "knowledge" }, actor, T0);
  assert.equal((await getPostById(db, post.id)).categoryName, "Góc học tập");
  await assert.rejects(() => renameCategory(db, knowledge.id, "Tin tức", actor), code("duplicate"));
  await assert.rejects(() => renameCategory(db, 999, "X", actor), code("not_found"));
  assert.equal(
    (await renameCategory(db, knowledge.id, "Góc học tập", actor)).name,
    "Góc học tập",
    "giữ tên cũ không bị coi là trùng",
  );
});

test("đổi thứ tự: đổi chỗ với mục kề, đầu/cuối danh sách thì không làm gì", async () => {
  const db = await openMemoryDb();
  const slugs = async () => (await listCategories(db)).map((c) => c.slug);
  const [news, knowledge] = await listCategories(db);
  await moveCategory(db, knowledge.id, -1, actor, T0);
  assert.deepEqual((await slugs()).slice(0, 2), ["knowledge", "news"]);
  await moveCategory(db, knowledge.id, -1, actor, T0); // đã ở đầu
  assert.deepEqual((await slugs()).slice(0, 2), ["knowledge", "news"]);
  await moveCategory(db, news.id, 1, actor, T0);
  assert.deepEqual((await slugs()).slice(0, 3), ["knowledge", "events", "news"]);
  assert.deepEqual(
    (await listCategories(db)).map((c) => c.position),
    [0, 1, 2, 3, 4],
  );
});

test("xoá mục: bị chặn khi còn bài (kể cả nháp) và khi là mục cuối; mục trống thì xoá được", async () => {
  const db = await openMemoryDb();
  const events = await getCategoryBySlug(db, "events");
  const draft = await createPost(db, { ...base, title: "Giải hè", category: "events" }, actor, T0);
  await assert.rejects(() => deleteCategory(db, events.id, actor), code("in_use"));
  await updatePost(db, draft.id, { ...base, title: "Giải hè", category: "news" }, actor, T0 + 1);
  await deleteCategory(db, events.id, actor, T0 + 2);
  assert.equal(await getCategoryBySlug(db, "events"), null);
  await assert.rejects(() => deleteCategory(db, events.id, actor), code("not_found"));
  const only = await openMemoryDb();
  for (const c of (await listCategories(only)).slice(1)) await deleteCategory(only, c.id, actor);
  const [lastCategory] = await listCategories(only);
  await assert.rejects(() => deleteCategory(only, lastCategory.id, actor), code("last"));
  const actions = (await listAudit(db, 10)).map((r) => r.action);
  assert.ok(actions.includes("category_deleted"));
});

test("bài tham chiếu mục đã xoá bị chặn bởi khoá ngoại, mã mục lạ bị từ chối khi lưu bài", async () => {
  const db = await openMemoryDb();
  await assert.rejects(
    () => createPost(db, { ...base, title: "X", category: "khong-co" }, actor),
    (e) => e.code === "category",
  );
  const post = await createPost(db, { ...base, title: "Y", category: "stories" }, actor, T0);
  await assert.rejects(() => db.query("DELETE FROM categories WHERE slug='stories'"));
  // Không truyền mục khi sửa thì giữ mục hiện tại.
  assert.equal((await updatePost(db, post.id, { ...base, title: "Y2" }, actor, T0 + 1)).category, "stories");
});

test("mục đã có bài đăng: chỉ đếm bài đã đăng, theo thứ tự mục, và lọc bài theo mã mục", async () => {
  const db = await openMemoryDb();
  const a = await createPost(db, { ...base, title: "Giải A", category: "events" }, actor, T0);
  const b = await createPost(db, { ...base, title: "Tin B" }, actor, T0);
  await createPost(db, { ...base, title: "Nháp C", category: "knowledge" }, actor, T0);
  await setPublished(db, a.id, true, actor, T0 + 1);
  await setPublished(db, b.id, true, actor, T0 + 2);
  assert.deepEqual(
    (await listPublishedCategories(db)).map((c) => [c.slug, c.published]),
    [
      ["news", 1],
      ["events", 1],
    ],
  );
  const withCounts = (await listCategoriesWithCounts(db)).find((c) => c.slug === "knowledge");
  assert.deepEqual([withCounts.published, withCounts.total], [0, 1]);
  assert.deepEqual(
    (await listPublished(db, 1, 12, "events")).map((p) => p.title),
    ["Giải A"],
  );
});
