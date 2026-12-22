import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";

// seedMenu 看的是整张菜单表，和别的测试共用库会互相干扰，所以这里单独建一个临时库。
// db 模块按 DATABASE_URL 建连接池，因此先改环境变量，再动态导入。
const dbName = `panda_tably_seedtest_${Math.random().toString(36).slice(2, 8)}`;
const withDb = (name: string) => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  return url.toString();
};
async function admin(sql: string) {
  const client = new Client({ connectionString: withDb("postgres") });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

let menu: typeof import("./service");
let seedMenu: typeof import("./seed").seedMenu;
let closePool: () => Promise<void>;

beforeAll(async () => {
  await admin(`CREATE DATABASE ${dbName}`);
  const pool = new Pool({ connectionString: withDb(dbName) });
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  await pool.end();
  process.env.DATABASE_URL = withDb(dbName);
  menu = await import("./service");
  seedMenu = (await import("./seed")).seedMenu;
  const db = await import("@/lib/db");
  closePool = () => db.pool.end();
}, 60_000);

afterAll(async () => {
  await closePool?.();
  await admin(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});

const byName = async (en: string) => (await menu.listItems({ includeArchived: true })).find((i) => i.name.en === en)!;

test("seeding: full menu once, never over staff edits, tops up an untouched old demo menu", async () => {
  // 旧版示例库：只有两道菜、没有描述和标签。
  const mains = await menu.createCategory({ name: { en: "Mains", zh: "主食" } });
  const drinks = await menu.createCategory({ name: { en: "Drinks", zh: "饮品" } });
  await menu.createItem({ categoryId: mains.id, name: { en: "Char Kway Teow", zh: "炒粿条" }, priceCents: 780 });
  const water = await menu.createItem({ categoryId: drinks.id, name: { en: "Barley Water", zh: "薏米水" }, priceCents: 250 });
  // 员工改过价的那道，之后一个字段都不能动。
  await new Promise((r) => setTimeout(r, 5));
  await menu.updateItem(water.id, { categoryId: drinks.id, name: water.name as { en: string }, priceCents: 300 });

  expect(await seedMenu()).toBe(22);
  expect(await menu.listCategories()).toHaveLength(5);
  expect((await menu.listCategories()).map((c) => c.name.en)).toEqual(["Appetisers", "Mains", "Wok Dishes", "Desserts", "Drinks"]);
  expect(await byName("Barley Water")).toMatchObject({ priceCents: 300, tags: [], description: {} });
  expect(await byName("Char Kway Teow")).toMatchObject({ priceCents: 780, spiceLevel: 1, allergens: ["shellfish", "egg", "soy"] });

  const all = await menu.listItems({ includeArchived: true });
  expect(all).toHaveLength(24);
  expect(all.every((i) => i.imageUrl === null && i.name.en && i.name.zh)).toBe(true);
  expect(all.filter((i) => i.id !== water.id).every((i) => i.description.en && i.description.zh)).toBe(true);
  const rice = await byName("Hainanese Chicken Rice");
  expect(rice.priceCents).toBe(680);
  expect(rice.optionGroups.map((g) => [g.name.en, g.options.map((o) => [o.name.en, o.priceDeltaCents])])).toEqual([
    ["Chicken", [["Steamed", 0], ["Roasted", 0]]],
    ["Add-ons", [["Braised egg", 120], ["Extra chicken", 350]]],
  ]);

  const snapshot = JSON.stringify(all);
  expect(await seedMenu()).toBe(0);
  expect(JSON.stringify(await menu.listItems({ includeArchived: true }))).toBe(snapshot);

  // 门店自己加了菜（或改了名）之后，再跑种子什么都不加。
  await menu.createItem({ categoryId: mains.id, name: { en: "House Special" }, priceCents: 999 });
  await menu.updateItem(water.id, { categoryId: drinks.id, name: { en: "Job's Tears" }, priceCents: 300 });
  expect(await seedMenu()).toBe(0);
  expect(await menu.listItems({ includeArchived: true })).toHaveLength(25);
}, 60_000);
