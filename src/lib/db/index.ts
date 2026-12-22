import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import { getEnv } from "@/lib/env";
import { installDbErrorScrubbing } from "./scrub";

installDbErrorScrubbing(); // 失败查询的错误信息里不带参数值（日志里不能出现个人数据和密钥）

// 只在服务端使用（service / route handler / server action）。DATABASE_URL 没有 NEXT_PUBLIC_ 前缀，不会进前端包。
// 开发模式下热更新会反复执行本文件，用 globalThis 复用连接池，避免连接数涨满。
const globalForDb = globalThis as unknown as { pgPool?: Pool };

/**
 * 数据库忙或出故障时，请求在这些时间内报错（页面给出错提示和重试），而不是一直转圈。单位毫秒。
 * 只管本应用的连接池（网站、通知 worker、seed）：迁移（scripts/migrate.mts）和备份（pg_dump）自己连库，不受影响。
 * 前三项是数据库端的限制；query_timeout 是兜底：数据库连话都回不了（卡死、网络断）时才轮到它，所以要比它们长。
 */
export const POOL_TIMEOUTS = {
  /** 建连接，或 max 个连接全忙时排队等一个。 */
  connectionTimeoutMillis: 5_000,
  lock_timeout: 8_000,
  statement_timeout: 15_000,
  /** 事务开着却没动静（进程卡住）：断开它，别让行锁挂着。 */
  idle_in_transaction_session_timeout: 30_000,
  query_timeout: 20_000,
} satisfies PoolConfig;

/** 借出中的连接（事务）上要补的两件事；pool.query 走回调，出错时连接池自己会丢掉连接。 */
function guardClient(client: PoolClient) {
  // 借出中的连接断了（数据库重启）会发 error 事件，没人接整个进程就退出。错误本身由正在进行的查询抛给调用方。
  client.on("error", () => {});
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;
  client.query = ((...args: unknown[]) => {
    const result = query(...args);
    if (!(result instanceof Promise)) return result;
    return result.catch((error: Error) => {
      // 超时放弃后，那条查询仍占着连接，后面的全排在它后面：直接断掉，连接池会换一个新的。
      if (error.message === "Query read timeout") (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
      // drizzle 在 begin 失败时不归还连接（begin 写在 try 外面），不还的话每次故障漏掉一个名额，漏满整站就再也连不上。
      const first = args[0] as string | { text?: string };
      if (/^begin\b/i.test((typeof first === "string" ? first : first?.text) ?? "")) client.release(error);
      throw error;
    });
  }) as typeof client.query;
}

export function createPool(config: PoolConfig = {}) {
  // getEnv 会校验全部变量；缺 DATABASE_URL 时报错信息里有 .env.example 的指引。
  const env = getEnv();
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, ...POOL_TIMEOUTS, ...config });
  // 空闲连接断了（数据库重启、网络闪断）：记一行就好，连接池下次自己重连。
  pool.on("error", (error) => console.error("[db] 空闲连接断开：", error.message));
  pool.on("connect", guardClient);
  return pool;
}

export const pool = (globalForDb.pgPool ??= createPool());
export const db = drizzle(pool);
export type Db = typeof db;
