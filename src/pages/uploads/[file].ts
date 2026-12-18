// src/pages/uploads/[file].ts
// Chuyển hướng đường dẫn /uploads/<file> cũ sang URL công khai trên Supabase Storage.
export const prerender = false;
import type { APIRoute } from "astro";
import { isUploadName, uploadUrl } from "../../server/uploads";

export const GET: APIRoute = async ({ params }) => {
  const file = params.file ?? "";
  if (!isUploadName(file)) return new Response("Không tìm thấy", { status: 404 });
  const target = uploadUrl(file);
  if (target === `/uploads/${file}`) return new Response("Không tìm thấy", { status: 404 });
  return new Response(null, {
    status: 301,
    headers: {
      Location: target,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
};
