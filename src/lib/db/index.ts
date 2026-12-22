import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";

// 只在服务端使用（service / route handler / server action）。DATABASE_URL 没有 NEXT_PUBLIC_ 前缀，不会进前端包。
// 开发模式下热更新会反复执行本文件，用 globalThis 复用连接池，避免连接数涨满。
const globalForDb = globalThis as unknown as { pgPool?: Pool };

// getEnv 会校验全部变量；缺 DATABASE_URL 时报错信息里有 .env.example 的指引。
function createPool() {
  const pool = new Pool({ connectionString: getEnv().DATABASE_URL });
  // 数据库重启 / 断网时连接会自己抛 'error' 事件，没人监听 Node 就整个进程退出（worker 曾因此在每次重启数据库时崩掉）。
  // 空闲连接的错误走 pool 的事件（记一行，连接池会丢掉坏连接、下次重连）；借出中的连接挂在自己身上，正在跑的查询会照常报错。
  pool.on("error", (e) => console.error("[db] 数据库连接断开：", e.message));
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
}

export const pool = (globalForDb.pgPool ??= createPool());
export const db = drizzle(pool);
export type Db = typeof db;
