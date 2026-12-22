// 检测器自己的测试：它要是哪天悄悄失效（换了 drizzle / pg 版本），别的测试不会发现。
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";

afterAll(() => pool.end());

// 检测器抛错的同时会在 afterEach 里记账，所以这里故意犯错的用例用 test.fails：afterEach 失败 = 检测到了。
describe("transaction connection guard", () => {
  test.fails("catches a pool query inside a transaction, even when the error is swallowed", async () => {
    await db.transaction(async () => {
      await Promise.resolve(db.execute(sql`select 1`)).catch(() => {});
    });
  });

  test.fails("catches a second connection (nested db.transaction)", async () => {
    await db.transaction(async () => {
      await db.transaction(async () => {}).catch(() => {});
    });
  });

  test.fails("catches concurrent queries on the transaction connection", async () => {
    await db.transaction(async (tx) => {
      await Promise.allSettled([tx.execute(sql`select 1`), tx.execute(sql`select 2`)]);
    });
  });

  test("leaves savepoints and queries outside the transaction alone", async () => {
    await db.transaction(async (tx) => {
      await tx.transaction(async (sp) => {
        await sp.execute(sql`select 1`);
      });
    });
    await db.execute(sql`select 1`);
  });
});
