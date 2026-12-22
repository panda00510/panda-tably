// 食客菜单的筛选和排序。纯函数，有单测。
// 原则：没写就是「没写」。过敏原一栏空着的菜绝不能当成「不含」——保留在结果里并让客人问服务员；辣度同理。
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import type { Allergen, DietTag } from "@/modules/hq-menu";
import type { GuestCategory, GuestDish } from "../guest-types";

export type MenuFilters = { diet: DietTag[]; notSpicy: boolean; without: Allergen[] };
export const NO_FILTERS: MenuFilters = { diet: [], notSpicy: false, without: [] };
export const filterCount = (f: MenuFilters) => f.diet.length + f.without.length + (f.notSpicy ? 1 : 0);

/** 这道菜在当前筛选下要不要提醒「问服务员」：筛了它没写的那一项。 */
export function askStaff(dish: Pick<GuestDish, "allergens" | "spiceLevel">, f: MenuFilters): { allergens: boolean; spice: boolean } {
  return { allergens: f.without.length > 0 && dish.allergens.length === 0, spice: f.notSpicy && dish.spiceLevel === null };
}

/** 饮食标记只认明确标了的；「不含 X」和「不辣」只去掉明确标了含 / 辣的。 */
export const matchesFilters = (dish: Pick<GuestDish, "tags" | "allergens" | "spiceLevel">, f: MenuFilters): boolean =>
  f.diet.every((tag) => dish.tags.includes(tag)) && !(f.notSpicy && !!dish.spiceLevel) && !f.without.some((a) => dish.allergens.includes(a));

/**
 * 菜单上实际显示的内容：按搜索词和筛选过滤，空分类去掉；售罄的菜留着，排到本分类最后。
 */
export function visibleMenu(menu: GuestCategory[], query: string, filters: MenuFilters, locale: Locale, soldOut: (dish: GuestDish) => boolean): GuestCategory[] {
  const q = query.trim().toLowerCase();
  return menu.flatMap((c) => {
    const items = c.items.filter(
      (d) => matchesFilters(d, filters) && (!q || [d.name, d.description].some((text) => localize(text, locale).toLowerCase().includes(q))),
    );
    return items.length === 0 ? [] : [{ ...c, items: [...items].sort((a, b) => Number(soldOut(a)) - Number(soldOut(b))) }];
  });
}
