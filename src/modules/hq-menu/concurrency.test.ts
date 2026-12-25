import { eq, inArray } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { menuCategories, menuItems } from "./schema";
import { CategoryNotEmptyError, CategoryNotFoundError, createCategory, createItem, deleteCategory, getItem, updateItem } from "./service";

// 两个总部管理员同时操作。用另一条连接占住还没提交的改动，让撞车每次都发生，不靠运气。

const ids: number[] = [];
const category = async () => {
  const { id } = await createCategory({ name: { en: "Race" } });
  ids.push(id);
  return id;
};
const inCategory = (id: number) => db.select().from(menuItems).where(eq(menuItems.categoryId, id));

afterAll(async () => {
  await db.delete(menuItems).where(inArray(menuItems.categoryId, ids));
  await db.delete(menuCategories).where(inArray(menuCategories.id, ids));
  await pool.end();
});

/** 先让「别人」执行 sql 但不提交，再开始 op；等 op 被它挡住了才提交。返回 op 抛出的错误（没抛错返回 null）。 */
async function during(sql: string, params: unknown[], op: () => Promise<unknown>) {
  const other = await pool.connect();
  try {
    await other.query("begin");
    await other.query(sql, params);
    const running = op().then(
      () => null,
      (e: unknown) => e,
    );
    const { rows } = await other.query("select pg_backend_pid() as pid");
    await expect
      .poll(async () => (await pool.query("select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [rows[0].pid])).rowCount)
      .toBeGreaterThan(0);
    await other.query("commit");
    return await running;
  } finally {
    other.release(true); // 直接丢掉这条连接：没提交的事务随之回滚
  }
}

const deleting = (id: number): [string, unknown[]] => ["delete from menu_categories where id = $1", [id]];

test("新建菜品时分类刚被删掉：报「分类不存在」，不留下菜品", async () => {
  const gone = await category();
  const error = await during(...deleting(gone), () => createItem({ categoryId: gone, name: { en: "Late" }, priceCents: 100 }));
  expect(error).toBeInstanceOf(CategoryNotFoundError);
  expect(await inCategory(gone)).toEqual([]);
});

test("把菜挪进刚被删掉的分类：报「分类不存在」，菜原样不动", async () => {
  const home = await category();
  const gone = await category();
  const dish = await createItem({ categoryId: home, name: { en: "Stays" }, priceCents: 100 });
  const { version } = (await getItem(dish.id))!;
  const error = await during(...deleting(gone), () => updateItem(dish.id, { categoryId: gone, name: { en: "Moved" }, priceCents: 200 }, version));
  expect(error).toBeInstanceOf(CategoryNotFoundError);
  expect(await getItem(dish.id)).toMatchObject({ categoryId: home, name: { en: "Stays" }, priceCents: 100 });
});

test("反过来，删分类时别人刚往里存了菜：报「分类不是空的」，分类还在", async () => {
  const id = await category();
  const error = await during(
    "insert into menu_items (brand_id, category_id, name, price_cents) values (1, $1, $2, 100)",
    [id, JSON.stringify({ en: "Just added" })],
    () => deleteCategory(id),
  );
  expect(error).toBeInstanceOf(CategoryNotEmptyError);
  expect(await inCategory(id)).toHaveLength(1);
});
