// src/middleware.ts
//
// Chặn toàn bộ /admin trừ trang đăng nhập: không có phiên hợp lệ thì chuyển về đăng nhập.
// Trang công khai SSR gắn Cache-Control để Vercel CDN lưu tạm ngắn hạn, tránh gọi DB liên tục.
import { defineMiddleware } from "astro:middleware";
import { getSessionUser } from "./server/auth";
import { getDb } from "./server/db";
import { SESSION_COOKIE } from "./server/session";

const LOGIN_PATH = "/admin/login";

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  const inAdmin = pathname === "/admin" || pathname.startsWith("/admin/");

  if (!inAdmin) {
    const response = await next();
    if (
      context.request.method === "GET" &&
      response.status === 200 &&
      pathname !== "/healthz" &&
      !response.headers.has("Cache-Control")
    ) {
      response.headers.set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    }
    return response;
  }

  const token = context.cookies.get(SESSION_COOKIE)?.value ?? "";
  context.locals.user = await getSessionUser(getDb(), token);

  if (!context.locals.user && pathname !== LOGIN_PATH) return context.redirect(LOGIN_PATH);

  const response = await next();
  // Trang quản trị chứa dữ liệu nội bộ: không để trình duyệt hay proxy lưu lại.
  response.headers.set("Cache-Control", "no-store");
  return response;
});
