import { z } from "zod";
import type { useTranslations } from "next-intl";

// 菜品标签：辣度、饮食标记、过敏原。纯数据和纯函数，服务端、客户端、食客页都能用（不碰数据库）。
// 原则：没填 = 「未说明」。任何界面都不能反过来写成「不含坚果」之类。

export const DIET_TAGS = ["signature", "vegetarian", "vegan", "halal"] as const;
export const ALLERGENS = ["nuts", "shellfish", "fish", "dairy", "gluten", "egg", "soy"] as const;
/** 0 = 不辣（明确说明），1–3 = 微辣到特辣；null = 未说明。 */
export const SPICE_LEVELS = [0, 1, 2, 3] as const;

export type DietTag = (typeof DIET_TAGS)[number];
export type Allergen = (typeof ALLERGENS)[number];
export type SpiceLevel = (typeof SPICE_LEVELS)[number];
export type DishTags = { spiceLevel: SpiceLevel | null; tags: DietTag[]; allergens: Allergen[] };

/** 素食 / 纯素与过敏原的矛盾组合：标错了会伤到客人，保存时直接拒绝。 */
const FORBIDDEN_ALLERGENS: Partial<Record<DietTag, readonly Allergen[]>> = {
  vegetarian: ["fish", "shellfish"],
  vegan: ["fish", "shellfish", "dairy", "egg"],
};

export const allergenConflicts = (tags: readonly DietTag[], allergens: readonly Allergen[]) =>
  allergens.filter((a) => tags.some((t) => FORBIDDEN_ALLERGENS[t]?.includes(a)));

/** 去重并按固定顺序排列；纯素一定也是素食。 */
const normalise = <T extends string>(order: readonly T[], picked: readonly T[]) => order.filter((x) => picked.includes(x));
export const normaliseDietTags = (picked: readonly DietTag[]) =>
  normalise(DIET_TAGS, picked.includes("vegan") ? [...picked, "vegetarian"] : picked);

export const dishTagsShape = {
  spiceLevel: z.literal(SPICE_LEVELS).nullable().default(null),
  tags: z.array(z.enum(DIET_TAGS)).max(20).default([]).transform(normaliseDietTags),
  allergens: z
    .array(z.enum(ALLERGENS))
    .max(20)
    .default([])
    .transform((a) => normalise(ALLERGENS, a)),
};

// ---------- 显示 ----------

/** `useTranslations("DishTags")` 或 `getTranslations("DishTags")` 的返回值。 */
export type DishTagTranslator = ReturnType<typeof useTranslations<"DishTags">>;

export type DishTagLabel =
  | { kind: "diet"; value: DietTag; label: string }
  | { kind: "spice"; value: 1 | 2 | 3; label: string };

/**
 * 菜单卡片上的标签（不含过敏原，过敏原用 allergenText 单独成句）。
 * 纯素只显示「纯素」，不再重复显示「素食」；辣度 0 和未说明都不显示，免得每杯饮料都挂一个「不辣」。
 */
export function dishTagLabels(dish: Pick<DishTags, "spiceLevel" | "tags">, t: DishTagTranslator): DishTagLabel[] {
  const diet = dish.tags
    .filter((tag) => !(tag === "vegetarian" && dish.tags.includes("vegan")))
    .map((value) => ({ kind: "diet" as const, value, label: t(`diet.${value}`) }));
  const spice = dish.spiceLevel ? [{ kind: "spice" as const, value: dish.spiceLevel, label: t(`spice.${dish.spiceLevel}`) }] : [];
  // 招牌排最前，其次辣度，再是饮食标记
  return [...diet.filter((d) => d.value === "signature"), ...spice, ...diet.filter((d) => d.value !== "signature")];
}

/** 「含坚果和乳制品」。没有填过敏原时返回 null —— 界面什么都不写，绝不写「不含」。 */
export function allergenText(allergens: readonly Allergen[], t: DishTagTranslator, locale: string): string | null {
  if (allergens.length === 0) return null;
  const list = new Intl.ListFormat(locale, { type: "conjunction" }).format(allergens.map((a) => t(`allergen.${a}`)));
  return t("contains", { list });
}
