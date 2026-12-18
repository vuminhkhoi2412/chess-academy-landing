// src/pages/healthz.ts
// Kiểm tra server còn sống và kết nối được Supabase Postgres (dùng cho monitoring & keep-alive cron).
export const prerender = false;
import type { APIRoute } from "astro";
import { getDb } from "../server/db";

export const GET: APIRoute = async () => {
  try {
    await getDb().queryOne("SELECT 1");
    return new Response("ok", { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response("db error", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
};
