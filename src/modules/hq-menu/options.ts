import { z } from "zod";
import { requiredLocalizedTextInput } from "@/i18n/localized-text-input";
import type { LocalizedText } from "@/i18n/localized-text";

/**
 * 菜品的选项组，例如「辣度（必选 1 个）」「加料（最多 3 个）」。
 * id 由服务端生成且保存后不变：购物车行记的是选项 id，改名改价不影响已加入的购物车。
 */
export type MenuOption = { id: string; name: LocalizedText; priceDeltaCents: number };
export type OptionGroup = { id: string; name: LocalizedText; minSelect: number; maxSelect: number; options: MenuOption[] };

const optionId = z.string().regex(/^[a-z0-9]{1,24}$/).optional();
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

const optionInput = z.object({
  id: optionId,
  name: requiredLocalizedTextInput(60),
  priceDeltaCents: z.int().min(0).max(100_000).default(0),
});

const groupInput = z
  .object({
    id: optionId,
    name: requiredLocalizedTextInput(60),
    minSelect: z.int().min(0).max(20).default(0),
    maxSelect: z.int().min(1).max(20).default(1),
    options: z.array(optionInput).min(1).max(30),
  })
  .refine((g) => g.minSelect <= g.maxSelect, { message: "minSelect cannot exceed maxSelect", path: ["minSelect"] })
  .refine((g) => g.maxSelect <= g.options.length, { message: "maxSelect exceeds the number of options", path: ["maxSelect"] });

/** 校验选项组并补齐 id；同一菜品内 id 不能重复。 */
export const optionGroupsInput = z
  .array(groupInput)
  .max(10)
  .transform((groups): OptionGroup[] =>
    groups.map((g) => ({
      id: g.id ?? newId(),
      name: g.name,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      options: g.options.map((o) => ({ id: o.id ?? newId(), name: o.name, priceDeltaCents: o.priceDeltaCents })),
    })),
  )
  .refine((groups) => {
    const ids = groups.flatMap((g) => [g.id, ...g.options.map((o) => o.id)]);
    return new Set(ids).size === ids.length;
  }, "Duplicate option ids");

/**
 * 食客选的选项是否合法；合法时返回加价合计（分），否则返回出错的选项组 id。
 * 下单（M4.3）时服务端再用它校验一次，不信任客户端算的价。
 */
export function priceSelection(
  groups: OptionGroup[],
  selected: Record<string, string[]>,
): { ok: true; deltaCents: number } | { ok: false; groupId: string } {
  let deltaCents = 0;
  // 不认识的组里真选了东西才算错；空数组是勾了又取消留下的，那一组后来删了也不影响这一行。
  for (const [key, picks] of Object.entries(selected)) if (picks.length > 0 && !groups.some((g) => g.id === key)) return { ok: false, groupId: key };
  for (const g of groups) {
    const picks = selected[g.id] ?? [];
    if (picks.length < g.minSelect || picks.length > g.maxSelect || new Set(picks).size !== picks.length)
      return { ok: false, groupId: g.id };
    for (const id of picks) {
      const opt = g.options.find((o) => o.id === id);
      if (!opt) return { ok: false, groupId: g.id };
      deltaCents += opt.priceDeltaCents;
    }
  }
  return { ok: true, deltaCents };
}
