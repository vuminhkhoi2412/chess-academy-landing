// src/server/session.ts
//
// Những chi tiết HTTP dùng chung của phiên đăng nhập: tên cookie, địa chỉ IP, định dạng giờ.

export const SESSION_COOKIE = "gc_session";

/**
 * Địa chỉ IP của người gọi, dùng để đếm lần đăng nhập sai.
 * Trên Vercel, header `x-vercel-forwarded-for` (hoặc `x-forwarded-for`) do Vercel Edge gắn đáng tin cậy.
 */
export function clientIp(headers: Headers, socketAddress: string | undefined): string {
  const vercelIp = headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercelIp) return vercelIp;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return socketAddress ?? "unknown";
}

const timeFormat = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  dateStyle: "short",
  timeStyle: "short",
});

export const formatTime = (ms: number): string => timeFormat.format(new Date(ms));
