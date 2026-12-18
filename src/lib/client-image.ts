// src/lib/client-image.ts
//
// Nén ảnh thông minh trên trình duyệt trước khi gửi lên Vercel Serverless (trần body 4.5 MB):
// - Ảnh <= 3.5 MB: giữ nguyên bản gốc để sharp trên server nén 1 lần duy nhất (chất lượng tối đa).
// - Ảnh > 3.5 MB (ảnh chụp điện thoại/banner nặng): thu nhỏ nhẹ về tối đa 2000px ở chất lượng cao (0.92)
//   để lọt trần 4 MB mà vẫn giữ độ nét tối đa trước khi sharp chuẩn hoá cuối cùng sang WebP 1600px.

const THRESHOLD_BYTES = 3.5 * 1024 * 1024;
const TARGET_MAX_BYTES = 3.9 * 1024 * 1024;
const MAX_WIDTH = 2000;

async function encodeCanvas(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

async function compressIfLarge(file: File): Promise<File> {
  if (file.size <= THRESHOLD_BYTES) return file;
  if (typeof createImageBitmap !== "function") return file;

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = bitmap.width > MAX_WIDTH ? MAX_WIDTH / bitmap.width : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);

    let blob = await encodeCanvas(canvas, "image/webp", 0.92);
    let mime = "image/webp";
    let ext = "webp";
    if (!blob || blob.type !== "image/webp") {
      blob = await encodeCanvas(canvas, "image/jpeg", 0.92);
      mime = "image/jpeg";
      ext = "jpg";
    }
    if (blob && blob.size > TARGET_MAX_BYTES) {
      blob = (await encodeCanvas(canvas, mime, 0.85)) ?? blob;
    }
    if (!blob || blob.size >= file.size) return file;

    const baseName = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([blob], `${baseName}.${ext}`, { type: mime, lastModified: file.lastModified });
  } catch {
    // Trình duyệt không giải mã được (ví dụ HEIC trên desktop): giữ nguyên file để server báo rõ.
    return file;
  } finally {
    bitmap?.close();
  }
}

/** Gắn bộ nén thông minh vào ô `<input type="file">`. */
export function attachSmartImageCompression(input: HTMLInputElement | null): void {
  if (!input) return;
  input.addEventListener("change", async () => {
    const files = Array.from(input.files ?? []);
    if (!files.some((f) => f.size > THRESHOLD_BYTES)) return;
    const dt = new DataTransfer();
    for (const file of files) {
      dt.items.add(await compressIfLarge(file));
    }
    input.files = dt.files;
  });
}
