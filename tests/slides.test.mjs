// tests/slides.test.mjs
// Chạy: npm test
// Khoá banner trang chủ: thứ tự, bật/tắt, kiểu hiển thị, kiểm tra mô tả ảnh và liên kết, giới hạn số slide, kích thước ảnh tối thiểu,
// nhật ký; và phân mục bài đăng (mặc định, đổi mục, lọc, đếm).
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { openMemoryDb } from "../src/server/db.ts";
import { SLIDES_POLICY } from "../src/server/policy.ts";
import { listAudit } from "../src/server/auth.ts";
import {
  SlideError,
  createSlide,
  deleteSlide,
  isSafeLink,
  listEnabledSlides,
  listSlides,
  moveSlide,
  setSlideEnabled,
  updateSlide,
} from "../src/server/slides.ts";
import { UploadError, processSlideImage } from "../src/server/uploads.ts";
import { countPublished, createPost, getPostById, listPublished, setPublished, updatePost } from "../src/server/posts.ts";

const actor = { id: 1, username: "nv.lan" };
const T0 = 1_800_000_000_000;
const text = (over = {}) => ({ layout: "photo", link: "/news", alt: "Lớp khai giảng", ...over });
const file = (n) => `${String(n).repeat(32).slice(0, 32)}.webp`;
const png = (width, height, extra = {}) =>
  sharp({ create: { width, height, channels: 3, background: "#184268" }, ...extra })
    .png()
    .toBuffer();

test("slide mới xếp cuối, bật sẵn; thứ tự đổi được lên/xuống và luôn liên tục", async () => {
  const db = await openMemoryDb();
  const a = await createSlide(db, file(1), text({ alt: "A" }), actor, T0);
  const b = await createSlide(db, file(2), text({ alt: "B" }), actor, T0);
  const c = await createSlide(db, file(3), text({ alt: "C" }), actor, T0);
  assert.deepEqual(
    (await listSlides(db)).map((s) => s.alt),
    ["A", "B", "C"],
  );
  assert.ok((await listSlides(db)).every((s) => s.enabled));
  await moveSlide(db, c.id, -1, actor, T0 + 1);
  assert.deepEqual(
    (await listSlides(db)).map((s) => s.alt),
    ["A", "C", "B"],
  );
  await moveSlide(db, a.id, -1, actor, T0 + 2); // đã ở đầu: không đổi
  await moveSlide(db, b.id, 1, actor, T0 + 3); // đã ở cuối: không đổi
  assert.deepEqual(
    (await listSlides(db)).map((s) => s.alt),
    ["A", "C", "B"],
  );
  assert.deepEqual(
    (await listSlides(db)).map((s) => s.position),
    [0, 1, 2],
  );
});

test("slide tắt không hiện ra trang chủ nhưng vẫn còn trong quản trị", async () => {
  const db = await openMemoryDb();
  const a = await createSlide(db, file(1), text({ alt: "A" }), actor, T0);
  await createSlide(db, file(2), text({ alt: "B" }), actor, T0);
  await setSlideEnabled(db, a.id, false, actor, T0 + 1);
  assert.deepEqual(
    (await listEnabledSlides(db)).map((s) => s.alt),
    ["B"],
  );
  assert.equal((await listSlides(db)).length, 2);
  await setSlideEnabled(db, a.id, true, actor, T0 + 2);
  assert.equal((await listEnabledSlides(db)).length, 2);
});

test("kiểm tra đầu vào: bắt buộc có mô tả ảnh, kiểu hợp lệ, liên kết không nguy hiểm", async () => {
  const db = await openMemoryDb();
  await assert.rejects(() => createSlide(db, file(1), text({ alt: "" }), actor), (e) => e instanceof SlideError && e.code === "alt");
  await assert.rejects(
    () => createSlide(db, file(1), text({ alt: "x".repeat(SLIDES_POLICY.altMax + 1) }), actor),
    (e) => e.code === "alt",
  );
  await assert.rejects(() => createSlide(db, file(1), text({ layout: "khac" }), actor), (e) => e.code === "layout");
  await assert.doesNotReject(() => createSlide(db, file(1), text({ layout: "poster", link: "", alt: "Chào mừng 20-11" }), actor));
  for (const link of ["javascript:alert(1)", "//evil.example", "http://khong-an-toan.vn", "data:text/html,x", "news", "/ có cách"])
    await assert.rejects(() => createSlide(db, file(2), text({ link }), actor), (e) => e.code === "link", link);
  for (const link of ["", "/news", "/#pricing", "https://www.facebook.com/global.chesss"])
    assert.equal(isSafeLink(link), true, link);
});

test("kiểu hiển thị lưu và sửa được", async () => {
  const db = await openMemoryDb();
  const a = await createSlide(db, file(1), text({ alt: "A" }), actor, T0);
  assert.equal(a.layout, "photo");
  assert.equal((await updateSlide(db, a.id, text({ alt: "A", layout: "poster" }), actor, T0 + 1)).layout, "poster");
});

test("tối đa số slide cho phép", async () => {
  const db = await openMemoryDb();
  for (let i = 0; i < SLIDES_POLICY.maxSlides; i++) await createSlide(db, file(i), text(), actor, T0);
  await assert.rejects(() => createSlide(db, file(9), text(), actor), (e) => e.code === "too_many");
});

test("sửa chữ, xoá trả về tên file để xoá ảnh thật, và mọi thay đổi đều vào nhật ký", async () => {
  const db = await openMemoryDb();
  const a = await createSlide(db, file(1), text({ alt: "A" }), actor, T0);
  await updateSlide(db, a.id, text({ alt: "A mới" }), actor, T0 + 1);
  assert.equal((await listSlides(db))[0].alt, "A mới");
  assert.equal((await listSlides(db))[0].file, file(1), "sửa chữ không đổi ảnh");
  assert.equal(await deleteSlide(db, a.id, actor, T0 + 2), file(1));
  assert.equal((await listSlides(db)).length, 0);
  await assert.rejects(() => updateSlide(db, 999, text(), actor), (e) => e.code === "not_found");
  const actions = (await listAudit(db, 10)).map((r) => r.action);
  for (const expected of ["slide_created", "slide_updated", "slide_deleted"]) assert.ok(actions.includes(expected), expected);
});

test("ảnh banner nhỏ hơn mức tối thiểu bị từ chối, đủ lớn thì được thu về 1600px webp", async () => {
  await assert.rejects(processSlideImage(await png(800, 450)), (e) => e instanceof UploadError && /1600×900/.test(e.message));
  await assert.rejects(processSlideImage(await png(1600, 600)), UploadError, "đủ rộng nhưng thấp hơn 900");
  const out = await processSlideImage(await png(2400, 1350));
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, SLIDES_POLICY.minWidth);
});

test("ảnh dọc xoay theo EXIF được tính theo chiều nhìn thấy", async () => {
  // 900×1600 gắn cờ xoay 90° trông như 1600×900: phải được nhận.
  const rotated = await sharp(await png(900, 1600)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  await assert.doesNotReject(processSlideImage(rotated));
});

test("bài mới mặc định thuộc mục Tin tức; đổi mục, lọc và đếm theo mục", async () => {
  const db = await openMemoryDb();
  const base = { summary: "", body: "Nội dung" };
  const news = await createPost(db, { ...base, title: "Tin A" }, actor, T0);
  const know = await createPost(db, { ...base, title: "Kiến thức B", category: "knowledge" }, actor, T0);
  assert.equal(news.category, "news");
  assert.equal(know.category, "knowledge");
  await setPublished(db, news.id, true, actor, T0 + 1);
  await setPublished(db, know.id, true, actor, T0 + 2);
  assert.equal(await countPublished(db), 2);
  assert.equal(await countPublished(db, "news"), 1);
  assert.deepEqual(
    (await listPublished(db, 1, 12, "knowledge")).map((p) => p.title),
    ["Kiến thức B"],
  );
  assert.equal((await listPublished(db, 1, 12)).length, 2);
  assert.equal((await updatePost(db, news.id, { ...base, title: "Tin A", category: "knowledge" }, actor, T0 + 3)).category, "knowledge");
  assert.equal(await countPublished(db, "news"), 0);
  await assert.rejects(() => createPost(db, { ...base, title: "X", category: "khac" }, actor), (e) => e.code === "category");
});

test("bài chèn không khai mục tự vào mục đầu tiên qua trigger", async () => {
  const db = await openMemoryDb();
  await db.query("INSERT INTO posts (slug,title,summary,body,status,created_at,updated_at) VALUES ('a','A','','x','draft',1,1)");
  assert.equal((await getPostById(db, 1)).category, "news");
});
