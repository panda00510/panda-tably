import { and, asc, eq, getTableColumns, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import { requiredLocalizedTextInput, localizedTextInput } from "@/i18n/localized-text-input";
import { dbId, isDbId, isStorableText } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { lockSortOrder } from "@/lib/db/sort-lock";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { deleteImages, imageExists, listImagesOlderThan, mediaHash, mediaUrl, saveImage, type CropFocus, type SavedImage } from "@/modules/media";
import { optionGroupsInput } from "./options";
import { DISH_PHOTO_ASPECT, DISH_PHOTO_WIDTH } from "./photo";
import { branchMenuItems, menuCategories, menuItems } from "./schema";
import { allergenConflicts, dishTagsShape } from "./tags";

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

export async function listCategories(exec: Pick<typeof db, "select"> = db): Promise<MenuCategory[]> {
  return exec.select().from(menuCategories).where(brandCategories).orderBy(asc(menuCategories.sortOrder), asc(menuCategories.id));
}

/** 新分类排在最后。 */
export async function createCategory(input: z.input<typeof categoryInput>): Promise<MenuCategory> {
  const data = categoryInput.parse(input);
  return db.transaction(async (tx) => {
    await lockSortOrder(tx, "menu");
    const [top] = await tx.select({ last: max(menuCategories.sortOrder) }).from(menuCategories).where(brandCategories);
    const [row] = await tx
      .insert(menuCategories)
      .values({ ...data, brandId: CURRENT_BRAND_ID, sortOrder: (top?.last ?? -1) + 1 })
      .returning();
    return row!;
  });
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

const idList = z.array(dbId).max(500);

/** 按传入顺序重排分类（拖拽排序后整体提交）。不属于本品牌的 id 被忽略。 */
export async function reorderCategories(ids: number[]) {
  const ordered = idList.parse(ids);
  await db.transaction(async (tx) => {
    await lockSortOrder(tx, "menu");
    for (const [i, id] of ordered.entries())
      await tx.update(menuCategories).set({ sortOrder: i }).where(and(brandCategories, eq(menuCategories.id, id)));
  });
}

// ---------- 菜品 ----------

export const itemInput = z
  .object({
    categoryId: dbId,
    name: requiredLocalizedTextInput(120),
    description: localizedTextInput(500).default({}),
    priceCents: z.int().min(0).max(MAX_PRICE_CENTS),
    // 本站上传的图片（/media/<哈希>.webp）或 https 外链。
    imageUrl: z
      .union([z.url({ protocol: /^https$/ }).refine(isStorableText), z.string().refine((v) => mediaHash(v) !== null), z.literal("")])
      .nullable()
      .default(null)
      .transform((v) => v || null),
    optionGroups: optionGroupsInput.default([]),
    ...dishTagsShape,
  })
  .superRefine((item, ctx) => {
    if (allergenConflicts(item.tags, item.allergens).length > 0)
      ctx.addIssue({ code: "custom", path: ["allergens"], message: "Allergens contradict the vegetarian / vegan tag" });
  });

export class PhotoNotFoundError extends Error {
  constructor(url: string) {
    super(`Uploaded photo ${url} not found`);
  }
}

async function assertPhoto(url: string | null) {
  const hash = mediaHash(url);
  if (hash && !(await imageExists(hash))) throw new PhotoNotFoundError(url!);
}

/** 删掉这些地址里已经没有任何菜品（含归档的）在用的上传图片。外链忽略。 */
async function releasePhotos(urls: (string | null)[]) {
  const hashes = urls.map(mediaHash).filter((h) => h !== null);
  if (hashes.length === 0) return;
  const rows = await db
    .select({ url: menuItems.imageUrl })
    .from(menuItems)
    .where(and(brandItems, inArray(menuItems.imageUrl, hashes.map(mediaUrl))));
  const used = new Set(rows.map((r) => mediaHash(r.url)));
  // ponytail: 查询和删除之间没有加锁；两个总部管理员在同一毫秒里复用同一张图才会撞上，撞上了重新传一次即可。
  await deleteImages(hashes.filter((h) => !used.has(h)));
}

/** 传了照片但没保存菜品的，留一天（表单可能还开着），之后在下次上传时顺手清掉。 */
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

/** 处理并保存一张菜品照片（4:3）。调用方负责先查权限。 */
export async function uploadDishPhoto(input: Buffer, focus: CropFocus): Promise<SavedImage> {
  const saved = await saveImage(input, { aspect: DISH_PHOTO_ASPECT, maxWidth: DISH_PHOTO_WIDTH, focus });
  try {
    await releasePhotos((await listImagesOlderThan(new Date(Date.now() - ORPHAN_AGE_MS))).map(mediaUrl));
  } catch (e) {
    console.error("[hq-menu] 清理没用到的图片失败：", e instanceof Error ? e.message : e);
  }
  return saved;
}

export class CategoryNotFoundError extends Error {
  constructor(id: number) {
    super(`Menu category ${id} not found`);
  }
}

async function assertCategory(id: number) {
  const [row] = await db.select({ id: menuCategories.id }).from(menuCategories).where(and(brandCategories, eq(menuCategories.id, id)));
  if (!row) throw new CategoryNotFoundError(id);
}

/** assertCategory 查过之后、写进去之前分类被别人删掉时，数据库按外键拒绝：换成同一个错误，界面才说得清。 */
const categoryGone = (id: number) => (e: unknown) => {
  throw isForeignKeyViolation(e) ? new CategoryNotFoundError(id) : e;
};

/** 新菜品排在所属分类最后，默认在所有分店可售。 */
export async function createItem(input: z.input<typeof itemInput>): Promise<MenuItem> {
  const data = itemInput.parse(input);
  await assertCategory(data.categoryId);
  await assertPhoto(data.imageUrl);
  return db.transaction(async (tx) => {
    await lockSortOrder(tx, "menu");
    const [top] = await tx
      .select({ last: max(menuItems.sortOrder) })
      .from(menuItems)
      .where(and(brandItems, eq(menuItems.categoryId, data.categoryId)));
    const [row] = await tx
      .insert(menuItems)
      .values({ ...data, brandId: CURRENT_BRAND_ID, sortOrder: (top?.last ?? -1) + 1 })
      .returning();
    return row!;
  }).catch(categoryGone(data.categoryId));
}

/**
 * 菜品内容的指纹：只含编辑器会改的列，归档、排序、分店估清都不会让它变（updatedAt 会被归档和排序刷新，不能用）。
 * ponytail: 现算的 md5，不加版本列；以后编辑器多一个字段，这里要跟着加。
 */
const contentVersion = sql<string>`md5(jsonb_build_array(${menuItems.categoryId}, ${menuItems.name}, ${menuItems.description}, ${menuItems.priceCents}, ${menuItems.imageUrl}, ${menuItems.optionGroups}, ${menuItems.spiceLevel}, ${menuItems.tags}, ${menuItems.allergens})::text)`;

export class ItemChangedError extends Error {
  constructor(id: number) {
    super(`Menu item ${id} was changed by someone else`);
  }
}

/**
 * 整条更新。选项保留原 id 才能让已加进购物车的选择继续有效，所以界面要把 id 原样传回。
 * openedVersion = 编辑器打开时 getItem 给的 version：之后内容被别人改过就抛 ItemChangedError，什么都不写。
 */
export async function updateItem(id: number, input: z.input<typeof itemInput>, openedVersion?: string): Promise<MenuItem | null> {
  const data = itemInput.parse(input);
  const opened = z.string().regex(/^[0-9a-f]{32}$/).optional().parse(openedVersion);
  const before = await getItem(id);
  // 真正的判断在下面带条件的 UPDATE。这里先拦一次，是为了别人换过照片时（旧图已删）提示「有人改过」而不是「照片不存在」。
  if (before && opened && before.version !== opened) throw new ItemChangedError(id);
  await assertCategory(data.categoryId);
  await assertPhoto(data.imageUrl);
  const [row] = await db
    .update(menuItems)
    .set(data)
    .where(and(brandItems, eq(menuItems.id, id), opened ? eq(contentVersion, opened) : undefined))
    .returning()
    .catch(categoryGone(data.categoryId));
  if (!row && before && opened) throw new ItemChangedError(id);
  // 换图或删图后，旧图没人用就删掉。
  if (row && before && before.imageUrl !== row.imageUrl) await releasePhotos([before.imageUrl]);
  return row ?? null;
}

/** 归档 / 恢复。归档后所有分店都看不到，数据和历史订单保留。 */
export async function setItemActive(id: number, isActive: boolean) {
  await db
    .update(menuItems)
    .set({ isActive: z.boolean().parse(isActive) })
    .where(and(brandItems, eq(menuItems.id, id)));
}

/** version 给编辑器用，保存时原样传回 updateItem。 */
export async function getItem(id: number): Promise<(MenuItem & { version: string }) | null> {
  if (!isDbId(id)) return null;
  const [row] = await db
    .select({ ...getTableColumns(menuItems), version: contentVersion })
    .from(menuItems)
    .where(and(brandItems, eq(menuItems.id, id)));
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
    await lockSortOrder(tx, "menu");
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
  .refine((p) => Object.values(p).some((v) => v !== undefined), "Nothing to change");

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
 * 下单事务里调用时传 exec（两条查询一前一后：同一个连接不能并发发查询）。
 */
export async function getBranchMenu(branchId: number, opts: { forGuests?: boolean } = {}, exec: Pick<typeof db, "select"> = db): Promise<BranchMenuCategory[]> {
  const categories = await listCategories(exec);
  const rows = await exec
    .select({ item: menuItems, setting: branchMenuItems })
    .from(menuItems)
    .leftJoin(
      branchMenuItems,
      and(eq(branchMenuItems.itemId, menuItems.id), eq(branchMenuItems.branchId, branchId)),
    )
    .where(and(brandItems, eq(menuItems.isActive, true)))
    .orderBy(asc(menuItems.sortOrder), asc(menuItems.id));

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
