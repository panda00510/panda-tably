import { eq, inArray } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { menuCategories, menuItems } from "./schema";
import {
  CategoryNotEmptyError,
  CategoryNotFoundError,
  createCategory,
  createItem,
  deleteCategory,
  getBranchMenu,
  getItem,
  listCategories,
  listItems,
  ItemChangedError,
  itemInput,
  MenuItemNotFoundError,
  reorderCategories,
  reorderItems,
  setBranchItem,
  setItemActive,
  updateCategory,
  updateItem,
} from "./service";

// 测试库在各测试文件间共享：只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const categoryIds: number[] = [];
const branchIds: number[] = [];

async function makeCategory(en = "Cat") {
  const c = await createCategory({ name: { en } });
  categoryIds.push(c.id);
  return c;
}
async function makeBranch() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `menu-${suffix}-${branchIds.length}`, name: { en: "Menu test" } })
    .returning();
  branchIds.push(b!.id);
  return b!;
}
const item = (categoryId: number, en: string, priceCents = 500) => createItem({ categoryId, name: { en }, priceCents });
const mine = <T extends { id: number }>(rows: T[], ids: number[]) => rows.filter((r) => ids.includes(r.id));

afterAll(async () => {
  if (categoryIds.length) {
    await db.delete(menuItems).where(inArray(menuItems.categoryId, categoryIds));
    await db.delete(menuCategories).where(inArray(menuCategories.id, categoryIds));
  }
  for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  await pool.end();
});

describe("categories", () => {
  test("new categories go last, rename and reorder work", async () => {
    const a = await makeCategory("A");
    const b = await makeCategory("B");
    expect(b.sortOrder).toBeGreaterThan(a.sortOrder);

    expect((await updateCategory(a.id, { name: { en: "Starters", zh: "前菜" } }))!.name).toEqual({ en: "Starters", zh: "前菜" });
    expect(await updateCategory(999_999, { name: { en: "x" } })).toBeNull();

    await reorderCategories([b.id, a.id]);
    expect(mine(await listCategories(), [a.id, b.id]).map((c) => c.id)).toEqual([b.id, a.id]);
  });

  test("a category without any language in its name is refused", async () => {
    await expect(createCategory({ name: { en: "  ", zh: "" } })).rejects.toBeInstanceOf(ZodError);
  });

  test("only empty categories can be deleted, archived items still count", async () => {
    const c = await makeCategory();
    const i = await item(c.id, "Soup");
    await setItemActive(i.id, false);
    await expect(deleteCategory(c.id)).rejects.toBeInstanceOf(CategoryNotEmptyError);

    const empty = await createCategory({ name: { en: "Empty" } });
    expect(await deleteCategory(empty.id)).toBe(true);
    expect(await deleteCategory(empty.id)).toBe(false);
  });
});

describe("items", () => {
  test("creates with cleaned input; option ids survive an update", async () => {
    const c = await makeCategory();
    const created = await createItem({
      categoryId: c.id,
      name: { en: " Laksa ", zh: "叻沙" },
      description: { en: "", zh: "椰浆汤底" },
      priceCents: 1280,
      imageUrl: "",
      optionGroups: [{ name: { en: "Spice" }, minSelect: 1, options: [{ name: { en: "Mild" } }, { name: { en: "Hot" } }] }],
    });
    expect(created).toMatchObject({ name: { en: "Laksa", zh: "叻沙" }, description: { zh: "椰浆汤底" }, imageUrl: null, isActive: true });
    const [group] = created.optionGroups;

    const updated = await updateItem(created.id, {
      categoryId: c.id,
      name: created.name,
      priceCents: 1380,
      imageUrl: "https://cdn.example.com/laksa.jpg",
      optionGroups: [{ ...group!, options: [...group!.options, { name: { en: "Extra hot" } }] }],
    });
    expect(updated!.priceCents).toBe(1380);
    expect(updated!.optionGroups[0]!.id).toBe(group!.id);
    expect(updated!.optionGroups[0]!.options.slice(0, 2).map((o) => o.id)).toEqual(group!.options.map((o) => o.id));
    expect(updated!.optionGroups[0]!.options).toHaveLength(3);
    expect(await updateItem(999_999, { categoryId: c.id, name: { en: "x" }, priceCents: 1 })).toBeNull();
  });

  test.each([
    ["negative price", { priceCents: -1 }],
    ["fractional cents", { priceCents: 1.5 }],
    ["absurd price", { priceCents: 100_000_000 }],
    ["no name", { name: { en: "" } }],
    ["plain-http image", { imageUrl: "http://cdn.example.com/a.jpg" }],
    ["script image url", { imageUrl: "javascript:alert(1)" }],
    ["NUL in the image url", { imageUrl: "https://cdn.example.com/a\0.jpg" }],
  ])("refuses %s", async (_, override) => {
    const c = await makeCategory();
    await expect(createItem({ categoryId: c.id, name: { en: "Dish" }, priceCents: 500, ...override })).rejects.toBeInstanceOf(ZodError);
  });

  test("saving a form opened before someone else's change is refused; archive, sorting and sold-out are not changes", async () => {
    const c = await makeCategory();
    const branch = await makeBranch();
    const dish = await item(c.id, "Laksa", 800);
    const opened = (await getItem(dish.id))!;
    const form = itemInput.parse(opened);
    await setItemActive(dish.id, false);
    await setItemActive(dish.id, true);
    await reorderItems(c.id, [dish.id]);
    await setBranchItem(branch.id, dish.id, { soldOut: true });

    expect((await updateItem(dish.id, { ...form, priceCents: 950 }, opened.version))!.priceCents).toBe(950); // A：涨价
    const stale = updateItem(dish.id, { ...form, name: { en: "Laksa", zh: "叻沙" } }, opened.version); // B：旧表单只补中文名
    await expect(stale).rejects.toBeInstanceOf(ItemChangedError);
    expect(await getItem(dish.id)).toMatchObject({ priceCents: 950, name: { en: "Laksa" } });

    // 两个人同时保存：恰好一个成功
    const { version } = (await getItem(dish.id))!;
    const results = await Promise.allSettled([1000, 1100].map((priceCents) => updateItem(dish.id, { ...form, priceCents }, version)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  test("refuses a category that does not exist", async () => {
    await expect(item(999_999, "Ghost")).rejects.toBeInstanceOf(CategoryNotFoundError);
  });

  test("archive hides from the library list but keeps the row; reorder within a category", async () => {
    const c = await makeCategory();
    const a = await item(c.id, "A");
    const b = await item(c.id, "B");
    await reorderItems(c.id, [b.id, a.id]);
    expect(mine(await listItems(), [a.id, b.id]).map((i) => i.id)).toEqual([b.id, a.id]);

    await setItemActive(a.id, false);
    expect(mine(await listItems(), [a.id, b.id]).map((i) => i.id)).toEqual([b.id]);
    expect(mine(await listItems({ includeArchived: true }), [a.id, b.id])).toHaveLength(2);
    expect((await getItem(a.id))!.isActive).toBe(false);
  });
});

describe("branch menu", () => {
  test("new items are on sale everywhere at the HQ price until a branch changes them", async () => {
    const c = await makeCategory();
    const branch = await makeBranch();
    const other = await makeBranch();
    const rice = await item(c.id, "Rice", 680);
    const noodle = await item(c.id, "Noodle", 780);
    const tea = await item(c.id, "Tea", 200);
    const archived = await item(c.id, "Old dish");
    await setItemActive(archived.id, false);

    await setBranchItem(branch.id, rice.id, { priceOverrideCents: 750 });
    await setBranchItem(branch.id, noodle.id, { soldOut: true });
    await setBranchItem(branch.id, tea.id, { enabled: false });
    // 只改一个字段时其他设置保留
    await setBranchItem(branch.id, rice.id, { soldOut: false });

    const staffView = (await getBranchMenu(branch.id)).find((x) => x.id === c.id)!;
    expect(staffView.items.map((i) => [i.id, i.enabled, i.soldOut, i.effectivePriceCents])).toEqual([
      [rice.id, true, false, 750],
      [noodle.id, true, true, 780],
      [tea.id, false, false, 200],
    ]);

    const guestView = (await getBranchMenu(branch.id, { forGuests: true })).find((x) => x.id === c.id)!;
    expect(guestView.items.map((i) => i.id)).toEqual([rice.id, noodle.id]); // 估清的保留、下架的不出现

    const otherView = (await getBranchMenu(other.id)).find((x) => x.id === c.id)!;
    expect(otherView.items.map((i) => [i.enabled, i.soldOut, i.effectivePriceCents])).toEqual([
      [true, false, 680],
      [true, false, 780],
      [true, false, 200],
    ]);

    // 清除改价回到总部价
    await setBranchItem(branch.id, rice.id, { priceOverrideCents: null });
    const after = (await getBranchMenu(branch.id)).find((x) => x.id === c.id)!;
    expect(after.items[0]!.effectivePriceCents).toBe(680);
  });

  test("guests never see a category whose items are all off", async () => {
    const c = await makeCategory();
    const branch = await makeBranch();
    const only = await item(c.id, "Only");
    await setBranchItem(branch.id, only.id, { enabled: false });
    expect((await getBranchMenu(branch.id, { forGuests: true })).some((x) => x.id === c.id)).toBe(false);
    expect((await getBranchMenu(branch.id)).some((x) => x.id === c.id)).toBe(true);
  });

  test("refuses empty patches, negative overrides and unknown items", async () => {
    const c = await makeCategory();
    const branch = await makeBranch();
    const dish = await item(c.id, "Dish");
    await expect(setBranchItem(branch.id, dish.id, {})).rejects.toBeInstanceOf(ZodError);
    await expect(setBranchItem(branch.id, dish.id, { priceOverrideCents: -5 })).rejects.toBeInstanceOf(ZodError);
    await expect(setBranchItem(branch.id, 999_999, { soldOut: true })).rejects.toBeInstanceOf(MenuItemNotFoundError);
  });
});

describe("sort order under concurrency", () => {
  test("parallel creates never share a number; opposite reorders do not deadlock", async () => {
    const categories = await Promise.all(Array.from({ length: 6 }, (_, i) => makeCategory(`P${i}`)));
    expect(new Set(categories.map((c) => c.sortOrder)).size).toBe(6);

    const categoryId = categories[0]!.id;
    const items = await Promise.all(Array.from({ length: 8 }, (_, i) => item(categoryId, `P${i}`)));
    expect(new Set(items.map((i) => i.sortOrder)).size).toBe(8);

    const ids = items.map((i) => i.id);
    for (let round = 0; round < 10; round++) await Promise.all([reorderItems(categoryId, ids), reorderItems(categoryId, ids.toReversed())]);
    const categoryIdsHere = categories.map((c) => c.id);
    for (let round = 0; round < 10; round++) await Promise.all([reorderCategories(categoryIdsHere), reorderCategories(categoryIdsHere.toReversed())]);
  });
});
