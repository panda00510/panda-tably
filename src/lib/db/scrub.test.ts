import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { isUniqueViolation, pgErrorCode } from "./errors";

// 验收：任何失败的查询，打进日志的内容（message、stack、Next 用的 util.inspect）里都不能出现参数值。
const SECRET = "+6598765432";
const EMAIL = "who@secret.test";

const fail = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (e) {
    return e as Error & { cause?: Error & { code?: string; constraint?: string; detail?: string }; query?: string };
  }
  throw new Error("查询本该失败");
};

/** 一个错误可能被打进日志的所有样子。 */
const logged = (e: Error) => [e.message, e.stack, String(e), inspect(e, { depth: 8 }), JSON.stringify({ ...e, cause: e.cause && { ...(e.cause as object) } })].join("\n");

const noSecrets = (e: Error) => {
  expect(logged(e)).not.toContain("98765432");
  expect(logged(e)).not.toContain("secret.test");
};

afterAll(() => pool.end());

describe("database errors never carry parameter values", () => {
  test("unknown relation: keeps SQL, code and stack, drops params", async () => {
    const e = await fail(() => db.execute(sql`select * from no_such_table where phone = ${SECRET} and email = ${EMAIL}`));
    noSecrets(e);
    expect(e.message).toContain("select * from no_such_table where phone = $1");
    expect(e.message).toContain("params: [2 redacted]");
    expect(pgErrorCode(e)).toBe("42P01");
    expect(e.stack).toMatch(/\n\s+at /);
  });

  test("unique violation inside a transaction: constraint survives, the value in detail does not", async () => {
    const e = await fail(() =>
      db.transaction(async (tx) => {
        await tx.execute(sql`create temp table scrub_u (phone text constraint scrub_u_phone_uq unique) on commit drop`);
        await tx.execute(sql`insert into scrub_u values (${SECRET})`);
        await tx.execute(sql`insert into scrub_u values (${SECRET})`);
      }),
    );
    noSecrets(e);
    expect(isUniqueViolation(e)).toBe(true);
    expect(e.cause?.constraint).toBe("scrub_u_phone_uq");
    expect(e.cause?.detail).toBe("Key (phone)=(…)");
  });

  test("check and not-null violations print the whole row in detail: dropped", async () => {
    const e = await fail(() =>
      db.transaction(async (tx) => {
        await tx.execute(sql`create temp table scrub_c (email text, n int not null) on commit drop`);
        await tx.execute(sql`insert into scrub_c values (${EMAIL}, null)`);
      }),
    );
    noSecrets(e);
    expect(pgErrorCode(e)).toBe("23502");
  });

  test("data exceptions quote the offending value in the message: replaced", async () => {
    for (const query of [sql`select ${SECRET + "x"}::int`, sql`select ${EMAIL}::timestamptz`, sql`select ${`{"a": ${SECRET}`}::jsonb`]) {
      const e = await fail(() => db.execute(query));
      noSecrets(e);
      expect(String(pgErrorCode(e)).startsWith("22"), e.cause?.message).toBe(true);
    }
  });
});
