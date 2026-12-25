import { z } from "zod";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { CategoryNotEmptyError, CategoryNotFoundError, ItemChangedError, MenuItemNotFoundError, PhotoNotFoundError } from "./service";

// 菜单后台的操作结果，在 server action 和界面之间传递（只含可序列化的数据）。

/** 简单操作（分类增删改、排序、归档）。 */
export type MenuActionResult = { ok: true } | { ok: false; error: "invalid" | "notEmpty" | "notFound" };

/** 菜品保存：出错时给出出错字段的路径，如 "name"、"optionGroups.0.options.1.name"；"conflict" = 别人刚改过这道菜。 */
export type ItemSaveResult = { ok: true; id: number } | { ok: false; errors: string[] };

/** 已知的业务错误 → 操作结果；其他错误原样抛出（交给出错页和日志）。 */
export function menuActionError(e: unknown): MenuActionResult {
  if (e instanceof z.ZodError) return { ok: false, error: "invalid" };
  if (e instanceof CategoryNotEmptyError) return { ok: false, error: "notEmpty" };
  // 菜品不存在，或门店不存在（分店设置行的外键）
  if (e instanceof CategoryNotFoundError || e instanceof MenuItemNotFoundError || isForeignKeyViolation(e))
    return { ok: false, error: "notFound" };
  throw e;
}

export function itemSaveError(e: unknown): ItemSaveResult {
  if (e instanceof z.ZodError) return { ok: false, errors: [...new Set(e.issues.map((i) => i.path.join(".")))] };
  if (e instanceof ItemChangedError) return { ok: false, errors: ["conflict"] };
  if (e instanceof CategoryNotFoundError) return { ok: false, errors: ["categoryId"] };
  if (e instanceof PhotoNotFoundError) return { ok: false, errors: ["imageUrl"] };
  throw e;
}
