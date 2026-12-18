// scripts/migrate.mjs
//
// Khởi tạo hoặc cập nhật lược đồ bảng trên Supabase Postgres từ `supabase/migrations/*.sql`.
//   npm run db:migrate
import { getDb, migrate } from "../src/server/db.ts";

const db = getDb();
try {
  await migrate(db);
  console.log("Đã chạy xong migration Postgres.");
} finally {
  await db.close();
}
