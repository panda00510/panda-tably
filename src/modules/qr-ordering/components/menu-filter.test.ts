import { describe, expect, test } from "vitest";
import type { GuestCategory, GuestDish } from "../guest-types";
import { askStaff, matchesFilters, NO_FILTERS, visibleMenu } from "./menu-filter";

const dish = (id: number, patch: Partial<GuestDish> = {}): GuestDish => ({
  id,
  name: { en: `Dish ${id}` },
  description: {},
  imageUrl: null,
  priceCents: 100,
  soldOut: false,
  optionGroups: [],
  spiceLevel: null,
  tags: [],
  allergens: [],
  ...patch,
});

describe("menu filters", () => {
  test("a dish with no allergen information is never presented as free of it", () => {
    const unknown = dish(1);
    const nutty = dish(2, { allergens: ["nuts"] });
    const soy = dish(3, { allergens: ["soy"] });
    const f = { ...NO_FILTERS, without: ["nuts" as const] };
    expect([unknown, nutty, soy].filter((d) => matchesFilters(d, f)).map((d) => d.id)).toEqual([1, 3]);
    expect(askStaff(unknown, f).allergens).toBe(true);
    expect(askStaff(soy, f).allergens).toBe(false);
    expect(askStaff(unknown, NO_FILTERS)).toEqual({ allergens: false, spice: false });
  });

  test("diet filters only keep dishes that say so; not-spicy drops the spicy ones and flags unstated", () => {
    const veg = dish(1, { tags: ["vegetarian"], spiceLevel: 2 });
    const plain = dish(2);
    const mild = dish(3, { spiceLevel: 0 });
    expect([veg, plain].filter((d) => matchesFilters(d, { ...NO_FILTERS, diet: ["vegetarian"] })).map((d) => d.id)).toEqual([1]);
    const f = { ...NO_FILTERS, notSpicy: true };
    expect([veg, plain, mild].filter((d) => matchesFilters(d, f)).map((d) => d.id)).toEqual([2, 3]);
    expect([askStaff(plain, f).spice, askStaff(mild, f).spice]).toEqual([true, false]);
  });

  test("sold-out dishes stay, sorted last in their category; search and empty categories", () => {
    const menu: GuestCategory[] = [
      { id: 1, name: {}, items: [dish(1, { soldOut: true }), dish(2), dish(3)] },
      { id: 2, name: {}, items: [dish(4, { name: { en: "Tea" } })] },
    ];
    const ids = (q: string) => visibleMenu(menu, q, NO_FILTERS, "en", (d) => d.soldOut).map((c) => c.items.map((d) => d.id));
    expect(ids("")).toEqual([[2, 3, 1], [4]]);
    expect(ids(" tea ")).toEqual([[4]]);
  });
});
