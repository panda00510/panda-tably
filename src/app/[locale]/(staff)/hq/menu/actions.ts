"use server";

import { refresh } from "next/cache";
import type { LocalizedText } from "@/i18n/localized-text";
import { dbId } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import {
  createCategory,
  createItem,
  deleteCategory,
  itemSaveError,
  menuActionError,
  reorderCategories,
  reorderItems,
  setItemActive,
  updateCategory,
  updateItem,
  type ItemSaveResult,
  type MenuActionResult,
} from "@/modules/hq-menu";
import type { ItemPayload } from "@/modules/hq-menu/components";

// 总部菜单库的操作。server action 可以被任何页面调用，所以每个都先自己查权限；入参由 service 用 zod 校验。
// 成功后 refresh() 让当前页面重新取数，列表马上显示新结果。

async function run(op: () => Promise<unknown>): Promise<MenuActionResult> {
  await requireRole("hq_admin");
  let found: unknown;
  try {
    found = await op();
  } catch (e) {
    const failed = menuActionError(e);
    refresh(); // 多半是别人刚改过：页面换成现在的样子，提示才对得上
    return failed;
  }
  refresh();
  if (found === null || found === false) return { ok: false, error: "notFound" };
  return { ok: true };
}

export const createCategoryAction = async (name: LocalizedText) => run(() => createCategory({ name }));
export const renameCategoryAction = async (id: number, name: LocalizedText) => run(() => updateCategory(dbId.parse(id), { name }));
export const deleteCategoryAction = async (id: number) => run(() => deleteCategory(dbId.parse(id)));
export const reorderCategoriesAction = async (ids: number[]) => run(() => reorderCategories(ids));
export const reorderItemsAction = async (categoryId: number, ids: number[]) => run(() => reorderItems(dbId.parse(categoryId), ids));
export const setItemActiveAction = async (id: number, isActive: boolean) => run(() => setItemActive(dbId.parse(id), isActive));

/** 新建（id 为 null）或保存菜品。成功后由编辑器跳回菜单列表。 */
export async function saveItemAction(id: number | null, payload: ItemPayload): Promise<ItemSaveResult> {
  await requireRole("hq_admin");
  try {
    // 保存已有的菜必须带打开时的版本（没带按不合法处理），别人刚改过就拒绝，不覆盖。
    const item = id === null ? await createItem(payload) : await updateItem(dbId.parse(id), payload, payload?.version ?? "");
    return item ? { ok: true, id: item.id } : { ok: false, errors: ["id"] };
  } catch (e) {
    const failed = itemSaveError(e);
    if (!failed.ok && failed.errors.includes("categoryId")) refresh(); // 分类没了：下拉框换成还在的那些
    return failed;
  }
}
