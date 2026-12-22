// 连接池在数据库忙、卡死、断开时的表现：要在限定时间内报错，之后能自己恢复。
// 「卡死」和「断开」用一个本机 TCP 转发模拟，不动真正的数据库服务。
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { connect, createServer, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createPool, POOL_TIMEOUTS } from "./index";

const target = new URL(process.env.DATABASE_URL!);
const sockets = new Set<Socket>();
let frozen = false;
const proxy = createServer((client) => {
  const server = connect(Number(target.port || 5432), target.hostname);
  for (const [from, to] of [[client, server], [server, client]] as const) {
    sockets.add(from);
    from.on("data", (d) => !frozen && to.write(d));
    from.on("error", () => {});
    from.on("close", () => (sockets.delete(from), to.destroy()));
  }
});
let url = "";
const pools: ReturnType<typeof createPool>[] = [];
const open = (config: Parameters<typeof createPool>[0]) => {
  const pool = createPool({ connectionString: url, ...config });
  pools.push(pool);
  return { pool, db: drizzle(pool) };
};
const code = (e: unknown) => ((e as { cause?: { code?: string; message?: string } }).cause ?? (e as { code?: string; message?: string }));

beforeAll(async () => {
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const u = new URL(target);
  u.hostname = "127.0.0.1";
  u.port = String((proxy.address() as { port: number }).port);
  url = u.toString();
});
afterEach(async () => {
  frozen = false;
  await Promise.all(pools.splice(0).map((p) => p.end()));
});
afterAll(() => {
  for (const s of sockets) s.destroy();
  proxy.close();
});

describe("pool limits", () => {
  test("the database enforces statement and lock timeouts set by the pool", async () => {
    const { db } = open({});
    const { rows } = await db.execute(sql`select current_setting('statement_timeout') s, current_setting('lock_timeout') l, current_setting('idle_in_transaction_session_timeout') i`);
    expect(rows[0]).toEqual({ s: "15s", l: "8s", i: "30s" });
    // 客户端兜底比数据库端的限制长，否则数据库还没来得及报错连接就被砍了。
    expect(POOL_TIMEOUTS.query_timeout).toBeGreaterThan(POOL_TIMEOUTS.statement_timeout);
    expect(POOL_TIMEOUTS.statement_timeout).toBeGreaterThan(POOL_TIMEOUTS.lock_timeout);
  });

  test("all connections busy: the next request fails after the queue timeout instead of waiting forever", async () => {
    const { db } = open({ max: 1, connectionTimeoutMillis: 200 });
    const busy = db.execute(sql`select pg_sleep(0.6)`).then(() => "done");
    await expect(db.execute(sql`select 1`)).rejects.toSatisfy((e) => /timeout exceeded when trying to connect/.test(code(e).message ?? ""));
    expect(await busy).toBe("done");
  });

  test("a lock held by someone else fails the waiter, and the connection is reusable", async () => {
    const holder = await open({}).pool.connect(); // 「别人」的事务
    await holder.query("begin");
    await holder.query("select pg_advisory_xact_lock(918273)");
    const waiter = open({ max: 1, lock_timeout: 200 });
    await expect(waiter.db.transaction((tx) => tx.execute(sql`select pg_advisory_xact_lock(918273)`))).rejects.toSatisfy((e) => code(e).code === "55P03");
    expect((await waiter.db.execute(sql`select 1 as ok`)).rows).toEqual([{ ok: 1 }]);
    await holder.query("commit");
    holder.release();
  });

  test("a frozen database fails queries and transactions, leaks no connection slot, and recovers", async () => {
    const { pool, db } = open({ max: 2, connectionTimeoutMillis: 200, query_timeout: 300 });
    await Promise.all([db.execute(sql`select 1`), db.execute(sql`select 1`)]);
    frozen = true;
    // 两个事务（卡在 begin 上）和之后的请求都要报错。
    const outcomes = await Promise.allSettled([db.transaction((tx) => tx.execute(sql`select 1`)), db.transaction((tx) => tx.execute(sql`select 1`)), db.execute(sql`select 1`)]);
    expect(outcomes.map((o) => o.status)).toEqual(["rejected", "rejected", "rejected"]);
    frozen = false;
    await vi.waitFor(() => expect(pool.totalCount).toBe(0));
    expect((await db.transaction((tx) => tx.execute(sql`select 1 as ok`))).rows).toEqual([{ ok: 1 }]);
  });

  test("connections cut while idle or in a transaction do not crash the process", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = open({ max: 2 });
    const cut = () => {
      for (const s of sockets) s.destroy();
    };
    await db.execute(sql`select 1`);
    cut(); // 空闲时断开（数据库重启）
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        cut(); // 事务中途断开
        await new Promise((r) => setTimeout(r, 50));
        await tx.execute(sql`select 1`);
      }),
    ).rejects.toThrow();
    expect((await db.execute(sql`select 1 as ok`)).rows).toEqual([{ ok: 1 }]);
    log.mockRestore();
  });
});
