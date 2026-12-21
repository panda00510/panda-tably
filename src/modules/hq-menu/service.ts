import { and, asc, eq, max } from "drizzle-orm";
import { z } from "zod";
import { requiredLocalizedTextInput, localizedTextInput } from "@/i18n/localized-text-input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { optionGroupsInput } from "./options";
import { branchMenuItems, menuCategories, menuItems } from "./schema";

export type MenuCategory = typeof menuCategories.$inferSelect;
export type MenuItem = typeof menuItems.$inferSelect;

/** 某家分店看到的一道菜：总部资料 + 本店设置（没设置过就是默认值）。 */
export type BranchMenuItem = MenuItem & {
  enabled: boolean;
  soldOut: boolean;
  priceOverrideCents: number | null;
  /** 本店实际售价：有改价用改价，否则总部价。 */
  effectivePriceCents: number;
};
export type BranchMenuCategory = MenuCategory & { items: BranchMenuItem[] };

const brandCategories = eq(menuCategories.brandId, CURRENT_BRAND_ID);
const brandItems = eq(menuItems.brandId, CURRENT_BRAND_ID);
const MAX_PRICE_CENTS = 10_000_000; // $100,000：挡住多打几个 0 的手误

// ---------- 分类 ----------

export const categoryInput = z.object({ name: requiredLocalizedTextInput(60) });

export class CategoryNotEmptyError extends Error {
  constructor(id: number) {
    super(`Category ${id} still has items`);
  }
}

export async function listCategories(): Promise<MenuCategory[]> {
  return db.select().from(menuCategories).where(brandCategories).orderBy(asc(menuCategories.sortOrder), asc(menuCategories.id));
}

/** 新分类排在最后。 */
export async function createCategory(input: z.input<typeof categoryInput>): Promise<MenuCategory> {
  const data = categoryInput.parse(input);
  const [top] = await db.select({ last: max(menuCategories.sortOrder) }).from(menuCategories).where(brandCategories);
  const [row] = await db
    .insert(menuCategories)
    .values({ ...data, brandId: CURRENT_BRAND_ID, sortOrder: (top?.last ?? -1) + 1 })
    .returning();
  return row!;
}

export async function updateCategory(id: number, input: z.input<typeof categoryInput>): Promise<MenuCategory | null> {
  const data = categoryInput.parse(input);
  const [row] = await db
    .update(menuCategories)
    .set(data)
    .where(and(brandCategories, eq(menuCategories.id, id)))
    .returning();
  return row ?? null;
}

/** 只能删空分类（含已归档菜品也算不空：历史订单还引用它们）。有菜品抛 CategoryNotEmptyError。 */
export async function deleteCategory(id: number): Promise<boolean> {
  try {
    const rows = await db
      .delete(menuCategories)
      .where(and(brandCategories, eq(menuCategories.id, id)))
      .returning({ id: menuCategories.id });
    return rows.length > 0;
  } catch (e) {
    if (isForeignKeyViolation(e)) throw new CategoryNotEmptyError(id);
    throw e;
  }
}

const idList = z.array(z.int().positive()).max(500);

/** 按传入顺序重排分类（拖拽排序后整体提交）。不属于本品牌的 id 被忽略。 */
export async function reorderCategories(ids: number[]) {
  const ordered = idList.parse(ids);
  await db.transaction(async (tx) => {
    for (const [i, id] of ordered.entries())
      await tx.update(menuCategories).set({ sortOrder: i }).where(and(brandCategories, eq(menuCategories.id, id)));
  });
}

// ---------- 菜品 ----------

export const itemInput = z.object({
  categoryId: z.int().positive(),
  name: requiredLocalizedTextInput(120),
  description: localizedTextInput(500).default({}),
  priceCents: z.int().min(0).max(MAX_PRICE_CENTS),
  imageUrl: z
    .union([z.url({ protocol: /^https$/ }), z.literal("")])
    .nullable()
    .default(null)
    .transform((v) => v || null),
  optionGroups: optionGroupsInput.default([]),
});

export class CategoryNotFoundError extends Error {
  constructor(id: number) {
    super(`Menu category ${id} not found`);
  }
}

async function assertCategory(id: number) {
  const [row] = await db.select({ id: menuCategories.id }).from(menuCategories).where(and(brandCategories, eq(menuCategories.id, id)));
  if (!row) throw new CategoryNotFoundError(id);
}

/** 新菜品排在所属分类最后，默认在所有分店可售。 */
export async function createItem(input: z.input<typeof itemInput>): Promise<MenuItem> {
  const data = itemInput.parse(input);
  await assertCategory(data.categoryId);
  const [top] = await db
    .select({ last: max(menuItems.sortOrder) })
    .from(menuItems)
    .where(and(brandItems, eq(menuItems.categoryId, data.categoryId)));
  const [row] = await db
    .insert(menuItems)
    .values({ ...data, brandId: CURRENT_BRAND_ID, sortOrder: (top?.last ?? -1) + 1 })
    .returning();
  return row!;
}

/** 整条更新。选项保留原 id 才能让已加进购物车的选择继续有效，所以界面要把 id 原样传回。 */
export async function updateItem(id: number, input: z.input<typeof itemInput>): Promise<MenuItem | null> {
  const data = itemInput.parse(input);
  await assertCategory(data.categoryId);
  const [row] = await db
    .update(menuItems)
    .set(data)
    .where(and(brandItems, eq(menuItems.id, id)))
    .returning();
  return row ?? null;
}

/** 归档 / 恢复。归档后所有分店都看不到，数据和历史订单保留。 */
export async function setItemActive(id: number, isActive: boolean) {
  await db
    .update(menuItems)
    .set({ isActive })
    .where(and(brandItems, eq(menuItems.id, id)));
}

export async function getItem(id: number): Promise<MenuItem | null> {
  const [row] = await db.select().from(menuItems).where(and(brandItems, eq(menuItems.id, id)));
  return row ?? null;
}

/** 总部菜单库：按分类顺序、分类内顺序排列。 */
export async function listItems(opts: { includeArchived?: boolean } = {}): Promise<MenuItem[]> {
  const rows = await db
    .select({ item: menuItems })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(opts.includeArchived ? brandItems : and(brandItems, eq(menuItems.isActive, true)))
    .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.id), asc(menuItems.sortOrder), asc(menuItems.id));
  return rows.map((r) => r.item);
}

/** 重排某分类下的菜品。不在该分类的 id 被忽略。 */
export async function reorderItems(categoryId: number, ids: number[]) {
  const ordered = idList.parse(ids);
  await db.transaction(async (tx) => {
    for (const [i, id] of ordered.entries())
      await tx
        .update(menuItems)
        .set({ sortOrder: i })
        .where(and(brandItems, eq(menuItems.categoryId, categoryId), eq(menuItems.id, id)));
  });
}

// ---------- 分店设置 ----------

export const branchItemPatch = z
  .object({
    enabled: z.boolean(),
    soldOut: z.boolean(),
    priceOverrideCents: z.int().min(0).max(MAX_PRICE_CENTS).nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "Nothing to change");

export class MenuItemNotFoundError extends Error {
  constructor(id: number) {
    super(`Menu item ${id} not found`);
  }
}

/**
 * 改分店对某道菜的设置：上下架、估清、改价。只改传入的字段。
 * 传的是目标值而不是「切换」，所以重复点击、网络重试都不会把状态翻回去。
 * 门店是否存在由外键保证（不存在时抛数据库错误）；调用方负责先查权限。
 */
export async function setBranchItem(branchId: number, itemId: number, patch: z.input<typeof branchItemPatch>) {
  const data = branchItemPatch.parse(patch);
  if (!(await getItem(itemId))) throw new MenuItemNotFoundError(itemId);
  await db
    .insert(branchMenuItems)
    .values({ brandId: CURRENT_BRAND_ID, branchId, itemId, ...data })
    .onConflictDoUpdate({ target: [branchMenuItems.branchId, branchMenuItems.itemId], set: data });
}

/**
 * 某家分店的菜单（已归档的菜品不出现）。
 * - 分店后台（默认）：包含本店下架的菜，用来重新上架。
 * - 食客端（forGuests）：只要本店上架的菜，空分类去掉；估清的菜保留，由界面标灰。
 */
export async function getBranchMenu(branchId: number, opts: { forGuests?: boolean } = {}): Promise<BranchMenuCategory[]> {
  const [categories, rows] = await Promise.all([
    listCategories(),
    db
      .select({ item: menuItems, setting: branchMenuItems })
      .from(menuItems)
      .leftJoin(
        branchMenuItems,
        and(eq(branchMenuItems.itemId, menuItems.id), eq(branchMenuItems.branchId, branchId)),
      )
      .where(and(brandItems, eq(menuItems.isActive, true)))
      .orderBy(asc(menuItems.sortOrder), asc(menuItems.id)),
  ]);

  const byCategory = new Map<number, BranchMenuItem[]>();
  for (const { item, setting } of rows) {
    const entry: BranchMenuItem = {
      ...item,
      enabled: setting?.enabled ?? true,
      soldOut: setting?.soldOut ?? false,
      priceOverrideCents: setting?.priceOverrideCents ?? null,
      effectivePriceCents: setting?.priceOverrideCents ?? item.priceCents,
    };
    if (opts.forGuests && !entry.enabled) continue;
    byCategory.set(item.categoryId, [...(byCategory.get(item.categoryId) ?? []), entry]);
  }

  return categories
    .map((c) => ({ ...c, items: byCategory.get(c.id) ?? [] }))
    .filter((c) => !opts.forGuests || c.items.length > 0);
}
