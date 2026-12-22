import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, serial } from "drizzle-orm/pg-core";
import { Client, type DatabaseError } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { localize } from "@/i18n/localized-text";
import { pool } from ".";
import { brandScope, localizedText, timestamps } from "./columns";

const url = process.env.DATABASE_URL!;
const connect = async () => {
  const c = new Client({ connectionString: url });
  await c.connect();
  return c;
};

describe("shared columns", () => {
  // 临时表只在当前连接可见，所以这里用单个 Client 而不是连接池。
  let client: Client;
  const things = pgTable("tmp_things", {
    id: serial("id").primaryKey(),
    ...brandScope,
    name: localizedText("name").notNull(),
    ...timestamps,
  });

  beforeAll(async () => {
    client = await connect();
    // 手写的 DDL 与上面的 Drizzle 定义对应；如果 columns.ts 改了列名/类型，下面的读写会失败。
    await client.query(`
      CREATE TEMP TABLE tmp_things (
        id serial PRIMARY KEY,
        brand_id integer NOT NULL DEFAULT 1,
        name jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
  });
  afterAll(() => client.end());

  test("brand_id defaults to 1, localized jsonb round-trips, timestamps are filled", async () => {
    const db = drizzle(client);
    const [row] = await db.insert(things).values({ name: { en: "Chicken Rice", zh: "海南鸡饭" } }).returning();

    expect(row?.brandId).toBe(1);
    expect(row?.createdAt).toBeInstanceOf(Date);
    expect(localize(row?.name, "zh")).toBe("海南鸡饭");

    const [again] = await db.select().from(things).where(eq(things.id, row!.id));
    expect(again?.name).toEqual({ en: "Chicken Rice", zh: "海南鸡饭" });
  });
});

describe("btree_gist exclusion constraint (anti double-booking foundation)", () => {
  const table = "tmp_blocks_" + process.pid;
  let setup: Client;

  beforeAll(async () => {
    setup = await connect();
    // 需要两个连接都能看到这张表，所以建普通表，测试结束删除。
    await setup.query(`
      DROP TABLE IF EXISTS ${table};
      CREATE TABLE ${table} (
        table_id integer NOT NULL,
        during tstzrange NOT NULL,
        EXCLUDE USING gist (table_id WITH =, during WITH &&)
      )`);
  });
  afterAll(async () => {
    await setup.query(`DROP TABLE IF EXISTS ${table}`);
    await setup.end();
  });

  test("two concurrent transactions booking overlapping slots: exactly one wins", async () => {
    const [a, b] = await Promise.all([connect(), connect()]);
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      await a.query(`INSERT INTO ${table} VALUES (7, '[2026-12-20 19:00+08, 2026-12-20 21:00+08)')`);

      // 无论 b 先到（等 a 提交后再判）还是后到，结果都必须是排他约束冲突 23P01。
      const bInsert = b
        .query(`INSERT INTO ${table} VALUES (7, '[2026-12-20 20:00+08, 2026-12-20 22:00+08)')`)
        .then(() => null, (e: DatabaseError) => e);
      await a.query("COMMIT");
      const err = await bInsert;
      await b.query("ROLLBACK");

      expect(err?.code).toBe("23P01");
      const { rows } = await setup.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBe(1);
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
  });

  test("back-to-back slots and other tables do not conflict", async () => {
    // 半开区间 [start, end)：21:00 结束与 21:00 开始不算重叠。
    await setup.query(`INSERT INTO ${table} VALUES (7, '[2026-12-20 21:00+08, 2026-12-20 23:00+08)')`);
    await setup.query(`INSERT INTO ${table} VALUES (8, '[2026-12-20 19:00+08, 2026-12-20 21:00+08)')`);
    const { rows } = await setup.query(`SELECT count(*)::int AS n FROM ${table}`);
    expect(rows[0].n).toBe(3);
  });
});

describe("connection pool", () => {
  // 数据库重启时连接会抛 'error' 事件；没人监听进程就退出了（生产 worker 曾因此崩掉）。
  test("a dropped connection, idle or checked out, does not crash the process", async () => {
    const client = await pool.connect();
    try {
      expect(() => client.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
      expect(() => pool.emit("error", new Error("idle client lost"), client)).not.toThrow();
    } finally {
      client.release(true);
    }
  });
});
