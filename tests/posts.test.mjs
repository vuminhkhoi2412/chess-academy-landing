// tests/posts.test.mjs
// Chạy: npm test
// Khóa hành vi bài đăng: slug tiếng Việt, nháp không lộ ra công khai, ảnh bìa, giới hạn, và xử lý ảnh tải lên.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { openMemoryDb } from "../src/server/db.ts";
import { POSTS_POLICY } from "../src/server/policy.ts";
import { listAudit } from "../src/server/auth.ts";
import {
  PostError,
  addImage,
  bodyHtml,
  bodyText,
  countPublished,
  getPostById,
  createPost,
  deletePost,
  getPublishedBySlug,
  listImages,
  listPublished,
  parseBody,
  removeImage,
  setCover,
  setPublished,
  slugify,
  updatePost,
} from "../src/server/posts.ts";
import { UploadError, isUploadName, processImage } from "../src/server/uploads.ts";
import { htmlToText, sanitizeBody } from "../src/server/rich-text.ts";

const actor = { id: 1, username: "nv.lan" };
const T0 = 1_800_000_000_000;
const input = (over = {}) => ({ title: "Giải cờ vua mùa hè 2026!", summary: "Tóm tắt", body: "Nội dung", ...over });

test("slug bỏ dấu tiếng Việt, và trùng tiêu đề thì thêm số", async () => {
  assert.equal(slugify("Giải cờ vua mùa hè 2026!"), "giai-co-vua-mua-he-2026");
  assert.equal(slugify("Đại hội Đồng đội"), "dai-hoi-dong-doi");
  assert.equal(slugify("!!!"), "bai-viet");
  const db = await openMemoryDb();
  assert.equal((await createPost(db, input(), actor, T0)).slug, "giai-co-vua-mua-he-2026");
  assert.equal((await createPost(db, input(), actor, T0)).slug, "giai-co-vua-mua-he-2026-2");
});

test("bài mới là nháp và không lộ ra công khai cho đến khi đăng", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input(), actor, T0);
  assert.equal(post.status, "draft");
  assert.equal(await getPublishedBySlug(db, post.slug), null);
  assert.equal(await countPublished(db), 0);
  await setPublished(db, post.id, true, actor, T0 + 1);
  assert.equal((await getPublishedBySlug(db, post.slug))?.title, post.title);
  await setPublished(db, post.id, false, actor, T0 + 2);
  assert.equal(await getPublishedBySlug(db, post.slug), null);
});

test("gỡ rồi đăng lại giữ nguyên giờ đăng đầu tiên; sửa tiêu đề giữ nguyên slug", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input(), actor, T0);
  await setPublished(db, post.id, true, actor, T0 + 10);
  await setPublished(db, post.id, false, actor, T0 + 20);
  await setPublished(db, post.id, true, actor, T0 + 30);
  const updated = await updatePost(db, post.id, input({ title: "Tiêu đề khác hẳn" }), actor, T0 + 40);
  assert.equal(updated.slug, post.slug);
  assert.equal(updated.publishedAt, T0 + 10);
});

test("không đăng được bài rỗng; kiểm tra độ dài và tiêu đề", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input({ body: "" }), actor, T0);
  await assert.rejects(() => setPublished(db, post.id, true, actor), (e) => e instanceof PostError && e.code === "empty");
  await assert.rejects(() => createPost(db, input({ title: "  " }), actor), (e) => e.code === "title");
  await assert.rejects(() => createPost(db, input({ title: "a".repeat(POSTS_POLICY.titleMax + 1) }), actor), (e) => e.code === "title");
  await assert.rejects(() => createPost(db, input({ summary: "a".repeat(POSTS_POLICY.summaryMax + 1) }), actor), (e) => e.code === "summary");
  await assert.rejects(() => createPost(db, input({ body: "a".repeat(POSTS_POLICY.bodyMax + 1) }), actor), (e) => e.code === "body");
});

test("bài có ảnh chỉ đăng được khi xác nhận phụ huynh đồng ý, và nhật ký ghi lại xác nhận đó", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input(), actor, T0);
  await addImage(db, post.id, "a.webp", "", actor, T0);
  await assert.rejects(() => setPublished(db, post.id, true, actor, T0 + 1), (e) => e.code === "consent");
  assert.equal(await getPublishedBySlug(db, post.slug), null);
  await setPublished(db, post.id, true, actor, T0 + 2, true);
  assert.ok(await getPublishedBySlug(db, post.slug));
  const entry = (await listAudit(db, 10)).find((a) => a.action === "post_published");
  assert.equal(entry.detail.photoConsent, true);
  // Gỡ bài không cần xác nhận.
  await setPublished(db, post.id, false, actor, T0 + 3);
});

test("danh sách công khai: mới nhất trước, có phân trang", async () => {
  const db = await openMemoryDb();
  for (let i = 1; i <= 3; i++) {
    const p = await createPost(db, input({ title: `Bài ${i}` }), actor, T0 + i);
    await setPublished(db, p.id, true, actor, T0 + i * 100);
  }
  assert.deepEqual(
    (await listPublished(db, 1, 2)).map((p) => p.title),
    ["Bài 3", "Bài 2"],
  );
  assert.deepEqual(
    (await listPublished(db, 2, 2)).map((p) => p.title),
    ["Bài 1"],
  );
});

test("ảnh: thêm, ảnh đầu là bìa, đổi bìa, gỡ, giới hạn số ảnh, xoá bài trả về file cần xoá", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input(), actor, T0);
  for (let i = 0; i < POSTS_POLICY.maxImages; i++)
    await addImage(db, post.id, `f${i}.webp`, ` chú  thích ${i} `, actor, T0);
  await assert.rejects(() => addImage(db, post.id, "x.webp", "", actor), (e) => e.code === "too_many_images");
  let images = await listImages(db, post.id);
  assert.equal(images[0].file, "f0.webp");
  assert.equal(images[0].caption, "chú thích 0");
  await setCover(db, post.id, images[3].id, actor);
  images = await listImages(db, post.id);
  assert.equal(images[0].file, "f3.webp");
  assert.equal(await removeImage(db, post.id, images[0].id, actor), "f3.webp");
  assert.equal(await removeImage(db, post.id, 99999, actor), null);
  assert.equal((await listImages(db, post.id))[0].file, "f0.webp");
  assert.equal((await deletePost(db, post.id, actor)).length, POSTS_POLICY.maxImages - 1);
  assert.equal((await listImages(db, post.id)).length, 0);
});

test("mỗi thay đổi đều có trong nhật ký", async () => {
  const db = await openMemoryDb();
  const p = await createPost(db, input(), actor, T0);
  await setPublished(db, p.id, true, actor, T0 + 1);
  const actions = (await listAudit(db, 50)).map((a) => a.action);
  for (const a of ["post_created", "post_published"]) assert.ok(actions.includes(a), a);
});

test("parseBody: dòng trống tách đoạn, '## ' là tiêu đề mục, HTML không có ý nghĩa gì", () => {
  assert.deepEqual(parseBody("Đoạn một\ndòng hai\n\n## Mục\n\nĐoạn <b>ba</b>"), [
    { kind: "p", text: "Đoạn một dòng hai" },
    { kind: "h2", text: "Mục" },
    { kind: "p", text: "Đoạn <b>ba</b>" },
  ]);
  assert.deepEqual(parseBody(""), []);
  assert.deepEqual(parseBody("##không có dấu cách"), [{ kind: "p", text: "##không có dấu cách" }]);
});

test("ảnh tải lên: thu nhỏ, đổi webp, xoá EXIF; từ chối file không phải ảnh hoặc quá lớn", async () => {
  const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#c33" } })
    .jpeg()
    .withExif({ IFD0: { Copyright: "bí mật" } })
    .toBuffer();
  const out = await processImage(big);
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, POSTS_POLICY.imageMaxWidth);
  assert.equal(meta.exif, undefined);
  const small = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#369" } }).png().toBuffer();
  assert.equal((await sharp(await processImage(small)).metadata()).width, 400);
  await assert.rejects(processImage(Buffer.from("không phải ảnh")), UploadError);
  await assert.rejects(processImage(new Uint8Array(0)), UploadError);
  await assert.rejects(processImage(new Uint8Array(POSTS_POLICY.maxUploadBytes + 1)), UploadError);
  assert.ok(isUploadName("a".repeat(32) + ".webp"));
  assert.ok(!isUploadName("../etc/passwd"));
});

test("lọc HTML: giữ định dạng cho phép, bỏ script, sự kiện, iframe, ảnh, kiểu dáng lạ và link nguy hiểm", () => {
  const ok = '<p>A <strong>đậm</strong> <em>nghiêng</em> <u>gạch</u> <span style="color:#a3141c">đỏ</span></p><h2>Mục</h2><ul><li>một</li></ul><ol><li>hai</li></ol>';
  assert.equal(sanitizeBody(ok), ok);
  assert.equal(sanitizeBody('<p onclick="x()">a<script>alert(1)</script></p>'), "<p>a</p>");
  assert.equal(sanitizeBody('<iframe src="https://e.com"></iframe><img src="x" onerror="x()"><p>b</p>'), "<p>b</p>");
  assert.equal(sanitizeBody('<p><a href="javascript:alert(1)">x</a></p>'), '<p><a rel="noopener noreferrer nofollow">x</a></p>');
  assert.equal(sanitizeBody('<span style="position:fixed;color:#fff;background:url(x)">t</span>'), '<span style="color:#fff">t</span>');
  assert.equal(sanitizeBody('<span style="color:expression(alert(1))">t</span>'), "<span>t</span>");
  assert.equal(sanitizeBody("<h5>x</h5><h6>y</h6>"), "xy");
  assert.equal(sanitizeBody("<b>b</b><i>i</i>"), "<strong>b</strong><em>i</em>");
});

test("lọc HTML: link ngoài mở tab mới có rel an toàn; mailto/tel được giữ; link ngoài danh sách bị bỏ href", () => {
  assert.equal(
    sanitizeBody('<a href="https://globalchess.edu.vn">x</a>'),
    '<a href="https://globalchess.edu.vn" target="_blank" rel="noopener noreferrer nofollow">x</a>',
  );
  assert.equal(sanitizeBody('<a href="mailto:a@b.vn">x</a>'), '<a href="mailto:a@b.vn" rel="noopener noreferrer nofollow">x</a>');
  assert.equal(sanitizeBody('<a href="data:text/html,x">x</a>'), '<a rel="noopener noreferrer nofollow">x</a>');
});

test("htmlToText bỏ thẻ và giải mã ký tự; bài rỗng hoặc chỉ khoảng trắng không đăng được", async () => {
  assert.equal(htmlToText("<p>Tom &amp; <strong>Jerry</strong></p><p> x </p>"), "Tom & Jerry x");
  const db = await openMemoryDb();
  const post = await createPost(db, input({ body: "<p> </p><p><br></p>" }), actor, T0);
  await assert.rejects(() => setPublished(db, post.id, true, actor), (e) => e.code === "empty");
});

test("lưu bài: HTML được lọc trước khi vào DB; độ dài tính theo chữ chứ không theo thẻ", async () => {
  const db = await openMemoryDb();
  const post = await createPost(db, input({ body: "<p>ok<script>bad()</script></p>" }), actor, T0);
  assert.equal((await getPostById(db, post.id)).body, "<p>ok</p>");
  assert.equal(post.bodyFormat, "html");
  const tagged = "<p><strong>a</strong></p>".repeat(7000); // HTML ~175 KB, chữ chỉ ~14.000 ký tự
  assert.ok(await createPost(db, input({ body: tagged }), actor, T0));
  await assert.rejects(
    () => createPost(db, input({ body: `<p>${"a".repeat(POSTS_POLICY.bodyMax + 1)}</p>` }), actor),
    (e) => e.code === "body",
  );
});

test("bài cũ dạng văn bản thuần vẫn hiển thị đúng, thoát ký tự HTML, và chuyển sang HTML khi sửa", async () => {
  const db = await openMemoryDb();
  await db.query(
    "INSERT INTO posts (slug, title, summary, body, body_format, status, created_at, updated_at) VALUES ('cu', 'Cũ', '', $1, 'text', 'draft', 1, 1)",
    ["Đoạn một\n\n## Mục\n\nCó <b>thẻ</b> & ký tự"],
  );
  const old = await getPostById(db, 1);
  assert.equal(old.bodyFormat, "text");
  assert.equal(bodyHtml(old), "<p>Đoạn một</p><h2>Mục</h2><p>Có &lt;b&gt;thẻ&lt;/b&gt; &amp; ký tự</p>");
  assert.equal(bodyText(old), "Đoạn một Mục Có <b>thẻ</b> & ký tự");
  const saved = await updatePost(db, 1, { title: "Cũ", summary: "", body: bodyHtml(old) }, actor, T0);
  assert.equal(saved.bodyFormat, "html");
  assert.equal(bodyHtml(saved), bodyHtml(old));
});

test("hiển thị lọc lại bài HTML phòng khi DB bị sửa ngoài ứng dụng", () => {
  assert.equal(bodyHtml({ bodyFormat: "html", body: "<p>x</p><script>y()</script>" }), "<p>x</p>");
});

test("lọc HTML: giữ tiêu đề 1-4, căn lề hợp lệ, bỏ căn lề lạ và kiểu dáng khác trên đoạn", () => {
  const ok = '<h1>A</h1><h2 style="text-align:center">B</h2><h3>C</h3><h4>D</h4><p style="text-align:justify">E</p>';
  assert.equal(sanitizeBody(ok), ok);
  assert.equal(sanitizeBody('<p style="text-align:evil;position:fixed;color:red">x</p>'), "<p>x</p>");
  assert.equal(sanitizeBody('<p style="text-align: right">x</p>'), '<p style="text-align:right">x</p>');
});

test("lọc HTML: checklist giữ được, ô tích luôn bị khoá, không thể là loại input khác", () => {
  const html =
    '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Xong</p></div></li></ul>';
  const out = sanitizeBody(html);
  assert.match(out, /<input type="checkbox" disabled="disabled" checked="checked" ?\/?>/);
  assert.match(out, /<p>Xong<\/p>/);
  assert.equal(sanitizeBody('<input type="text" value="x" onfocus="y()">'), '<input type="checkbox" disabled="disabled" />');
  assert.equal(sanitizeBody('<input type="checkbox">'), '<input type="checkbox" disabled="disabled" />');
});

test("đoạn trống có căn lề cũng bị bỏ; htmlToText ngắt chữ giữa các tiêu đề", () => {
  assert.equal(sanitizeBody('<p style="text-align:center"></p><p>x</p>'), "<p>x</p>");
  assert.equal(htmlToText("<h1>Một</h1><h3>Hai</h3>"), "Một Hai");
});
