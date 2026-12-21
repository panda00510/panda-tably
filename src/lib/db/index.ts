import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";

// 只在服务端使用（service / route handler / server action）。DATABASE_URL 没有 NEXT_PUBLIC_ 前缀，不会进前端包。
// 开发模式下热更新会反复执行本文件，用 globalThis 复用连接池，避免连接数涨满。
const globalForDb = globalThis as unknown as { pgPool?: Pool };

// getEnv 会校验全部变量；缺 DATABASE_URL 时报错信息里有 .env.example 的指引。
function createPool() {
  return new Pool({ connectionString: getEnv().DATABASE_URL });
}

export const pool = (globalForDb.pgPool ??= createPool());
export const db = drizzle(pool);
export type Db = typeof db;
