// src/server/uploads.ts
//
// Ảnh tải lên cho bài đăng & slide banner: kiểm tra đúng là ảnh, xoay theo EXIF rồi XOÁ toàn bộ EXIF
// (kể cả toạ độ GPS), thu nhỏ, đổi sang WebP rồi lưu lên Supabase Storage (public bucket).
// Tên file là chuỗi ngẫu nhiên, không dùng tên người tải lên.

import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { POSTS_POLICY, SLIDES_POLICY } from "./policy.ts";

export class UploadError extends Error {}

const NAME = /^[a-f0-9]{32}\.webp$/;
const ACCEPTED = new Set(["jpeg", "png", "webp", "heif", "gif"]);

export function isUploadName(name: string): boolean {
  return NAME.test(name);
}

export function storageBucket(): string {
  return process.env.SUPABASE_STORAGE_BUCKET?.trim() || "uploads";
}

/** URL công khai của ảnh trên Supabase Storage (hoặc fallback /uploads/<file> nếu chưa cấu hình). */
export function uploadUrl(name: string): string {
  const base = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (base && isUploadName(name)) {
    return `${base}/storage/v1/object/public/${storageBucket()}/${name}`;
  }
  return `/uploads/${name}`;
}

let storageClient: SupabaseClient | undefined;

function getStorageClient(): SupabaseClient {
  if (!storageClient) {
    const url = process.env.SUPABASE_URL?.trim();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!url || !key) {
      throw new UploadError("Thiếu cấu hình SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY trên server.");
    }
    storageClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return storageClient;
}

/** Xử lý ảnh trong bộ nhớ, chưa tải lên; dùng được cho test. */
export async function processImage(input: Uint8Array): Promise<Buffer> {
  if (input.byteLength === 0) throw new UploadError("File trống.");
  if (input.byteLength > POSTS_POLICY.maxUploadBytes)
    throw new UploadError(`Ảnh lớn quá ${POSTS_POLICY.maxUploadBytes / 1024 / 1024} MB. Hãy chọn ảnh nhỏ hơn.`);
  try {
    const meta = await sharp(input).metadata();
    if (!meta.format || !ACCEPTED.has(meta.format)) throw new UploadError("Chỉ nhận ảnh JPG, PNG, WebP hoặc HEIC.");
    return await sharp(input)
      .rotate()
      .resize({ width: POSTS_POLICY.imageMaxWidth, withoutEnlargement: true })
      .webp({ quality: POSTS_POLICY.imageQuality })
      .toBuffer();
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError("Không đọc được file này như một tấm ảnh.");
  }
}

/**
 * Ảnh banner: như ảnh bài đăng nhưng phải đủ lớn (SLIDES_POLICY) để không bị mờ khi phóng ra.
 * Kích thước tính theo chiều nhìn thấy, sau khi xoay theo EXIF.
 */
export async function processSlideImage(input: Uint8Array): Promise<Buffer> {
  try {
    const meta = await sharp(input).metadata();
    const swapped = (meta.orientation ?? 1) >= 5;
    const width = (swapped ? meta.height : meta.width) ?? 0;
    const height = (swapped ? meta.width : meta.height) ?? 0;
    if (width > 0 && (width < SLIDES_POLICY.minWidth || height < SLIDES_POLICY.minHeight))
      throw new UploadError(
        `Ảnh banner cần tối thiểu ${SLIDES_POLICY.minWidth}×${SLIDES_POLICY.minHeight} px (ảnh này ${width}×${height} px).`,
      );
  } catch (error) {
    if (error instanceof UploadError) throw error;
    // Không đọc được siêu dữ liệu: để processImage báo lỗi "không phải ảnh".
  }
  return processImage(input);
}

export async function saveImage(
  input: Uint8Array,
  process: (input: Uint8Array) => Promise<Buffer> = processImage,
): Promise<string> {
  const data = await process(input);
  const name = `${randomBytes(16).toString("hex")}.webp`;
  const { error } = await getStorageClient()
    .storage.from(storageBucket())
    .upload(name, data, {
      contentType: "image/webp",
      cacheControl: "31536000",
      upsert: false,
    });
  if (error) {
    console.error("[uploads] không tải được ảnh lên Supabase Storage:", error);
    throw new UploadError("Không lưu được ảnh lên máy chủ lưu trữ. Vui lòng thử lại.");
  }
  return name;
}

export async function deleteImages(names: string[]): Promise<void> {
  const valid = names.filter(isUploadName);
  if (valid.length === 0) return;
  const { error } = await getStorageClient().storage.from(storageBucket()).remove(valid);
  if (error) {
    console.error("[uploads] không xoá được ảnh trên Supabase Storage:", error);
  }
}
