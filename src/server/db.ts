// src/server/db.ts
//
// Kết nối Postgres (Supabase) qua `pg` cho runtime và PGlite trong RAM cho unit test.
// Lược đồ nằm ở `supabase/migrations/*.sql` để dùng chung với Supabase CLI và `npm run db:migrate`.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

// Chuyển BIGINT (OID 20) sang number cho timestamp ms và COUNT(*).
pg.types.setTypeParser(20, (value: string) => Number(value));

export interface Queryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T | null>;
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function wrapPgClient(client: pg.Pool | pg.PoolClient): Queryable {
  return {
    async query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      const result = await client.query(sql, params);
      return result.rows as T[];
    },
    async queryOne<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> {
      const result = await client.query(sql, params);
      return (result.rows[0] as T | undefined) ?? null;
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
  };
}

/** Kết nối Postgres thật (Supabase Transaction Pooler qua DATABASE_URL). */
export function openPgDb(connectionString: string): Db {
  const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
  // Bỏ tham số sslmode khỏi chuỗi kết nối để pg-connection-string không ghi đè tuỳ chọn ssl bên dưới.
  const parsed = new URL(connectionString);
  parsed.searchParams.delete("sslmode");
  const pool = new pg.Pool({
    connectionString: parsed.toString(),
    max: 5,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
  const base = wrapPgClient(pool);
  return {
    ...base,
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(wrapPgClient(client));
        await client.query("COMMIT");
        return out;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations");

/** Chạy các file SQL trong supabase/migrations/ theo thứ tự tên file (idempotent). */
export async function migrate(db: Db): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    await db.exec(sql);
  }
}

/** Mở Postgres trong RAM bằng PGlite và chạy toàn bộ migration (chỉ dùng cho test). */
export async function openMemoryDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();

  const wrap = (runner: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
    exec?: (sql: string) => Promise<unknown>;
  }): Queryable => ({
    async query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      const result = await runner.query(sql, params);
      return result.rows as T[];
    },
    async queryOne<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> {
      const result = await runner.query(sql, params);
      return (result.rows[0] as T | undefined) ?? null;
    },
    async exec(sql: string): Promise<void> {
      if (runner.exec) {
        await runner.exec(sql);
      } else {
        await runner.query(sql);
      }
    },
  });

  const base = wrap(pglite);
  const db: Db = {
    ...base,
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      return pglite.transaction(async (tx) => fn(wrap(tx)));
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };

  await migrate(db);
  return db;
}

let shared: Db | undefined;

/** DB dùng chung của tiến trình, đọc từ biến môi trường DATABASE_URL. */
export function getDb(): Db {
  if (!shared) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Thiếu biến môi trường DATABASE_URL.");
    shared = openPgDb(url);
  }
  return shared;
}
