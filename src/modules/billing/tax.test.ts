import { describe, expect, test } from "vitest";
import { calculateBill, MAX_SUBTOTAL_CENTS, taxRulesInput, type TaxRule } from "./tax";

const dineIn: TaxRule[] = [
  { name: "Service Charge", rateBp: 1000, cascading: false },
  { name: "GST", rateBp: 900, cascading: true },
];
const takeaway: TaxRule[] = [{ name: "GST", rateBp: 900, cascading: true }];

const amounts = (subtotal: number, rules: TaxRule[]) => {
  const b = calculateBill(subtotal, rules);
  return [...b.charges.map((c) => c.amountCents), b.totalCents];
};

describe("calculateBill", () => {
  test.each([
    // [说明, 小计(分), 规则, [各项费用..., 合计]]
    ["dine-in $100: SC 10.00, GST 9% x 110.00 = 9.90", 10_000, dineIn, [1000, 990, 11_990]],
    ["takeaway $100: GST only", 10_000, takeaway, [900, 10_900]],
    ["dine-in $12.34: SC 1.234 -> 1.23, GST 9% x 13.57 = 1.2213 -> 1.22", 1234, dineIn, [123, 122, 1479]],
    ["half-up at exactly .5: 5 cents x 10% = 0.5 -> 1", 5, [{ name: "SC", rateBp: 1000, cascading: false }], [1, 6]],
    ["just below .5 rounds down: 4 cents x 10% = 0.4 -> 0", 4, [{ name: "SC", rateBp: 1000, cascading: false }], [0, 4]],
    ["rounding happens at each step, not once at the end", 1005, dineIn, [101, 100, 1206]],
    ["empty bill: zero charges, still listed", 0, dineIn, [0, 0, 0]],
    ["no rules: total equals subtotal", 2500, [], [2500]],
    ["0% rule is kept with amount 0", 2500, [{ name: "Promo", rateBp: 0, cascading: false }], [0, 2500]],
    ["100% rule doubles the bill", 2500, [{ name: "X", rateBp: 10_000, cascading: false }], [2500, 5000]],
  ])("%s", (_, subtotal, rules, expected) => {
    expect(amounts(subtotal, rules)).toEqual(expected);
  });

  test("cascading uses subtotal + accrued charges as base; non-cascading ignores them", () => {
    const rules: TaxRule[] = [
      { name: "SC", rateBp: 1000, cascading: false },
      { name: "GST", rateBp: 900, cascading: true },
      { name: "Levy", rateBp: 500, cascading: false },
    ];
    const b = calculateBill(10_000, rules);
    expect(b.charges.map((c) => c.baseCents)).toEqual([10_000, 11_000, 10_000]);
    expect(b.charges.map((c) => c.amountCents)).toEqual([1000, 990, 500]);
    expect(b.totalCents).toBe(12_490);
  });

  test("rule order matters: GST listed before SC does not include SC in its base", () => {
    const reversed = [...dineIn].reverse();
    expect(amounts(10_000, reversed)).toEqual([900, 1000, 11_900]);
  });

  test("charge snapshot carries name and rate for printing the bill", () => {
    expect(calculateBill(10_000, takeaway).charges[0]).toEqual({ name: "GST", rateBp: 900, baseCents: 10_000, amountCents: 900 });
  });

  test("total always equals subtotal plus the sum of the charges (no penny drift)", () => {
    for (let s = 0; s <= 5000; s += 7) {
      const b = calculateBill(s, dineIn);
      expect(b.totalCents).toBe(b.subtotalCents + b.charges.reduce((n, c) => n + c.amountCents, 0));
    }
  });

  test("the largest allowed bill with the maximum number of rules stays exact", () => {
    const rules: TaxRule[] = Array.from({ length: 10 }, (_, i) => ({ name: `R${i}`, rateBp: 10_000, cascading: true }));
    const b = calculateBill(MAX_SUBTOTAL_CENTS, rules);
    expect(b.totalCents).toBe(MAX_SUBTOTAL_CENTS * 2 ** 10);
    expect(Number.isSafeInteger(b.totalCents)).toBe(true);
  });

  test.each([
    ["negative subtotal", -1, dineIn],
    ["fractional subtotal", 10.5, dineIn],
    ["NaN subtotal", NaN, dineIn],
    ["subtotal over the cap", MAX_SUBTOTAL_CENTS + 1, dineIn],
    ["negative rate", 100, [{ name: "X", rateBp: -1, cascading: false }]],
    ["fractional rate", 100, [{ name: "X", rateBp: 9.5, cascading: false }]],
    ["rate over 100%", 100, [{ name: "X", rateBp: 10_001, cascading: false }]],
    ["too many rules", 100, Array.from({ length: 11 }, () => ({ name: "X", rateBp: 1, cascading: false }))],
  ])("rejects %s", (_, subtotal, rules) => {
    expect(() => calculateBill(subtotal, rules)).toThrow(RangeError);
  });
});

describe("taxRulesInput", () => {
  test("accepts a valid ordered list and trims names", () => {
    expect(taxRulesInput.parse([{ name: " GST ", rateBp: 900, cascading: true }])).toEqual([{ name: "GST", rateBp: 900, cascading: true }]);
  });

  test.each([
    ["blank name", [{ name: "  ", rateBp: 900, cascading: true }]],
    ["rate as a percentage string", [{ name: "GST", rateBp: "9%", cascading: true }]],
    ["fractional basis points", [{ name: "GST", rateBp: 9.5, cascading: true }]],
    ["negative rate", [{ name: "GST", rateBp: -1, cascading: true }]],
    ["rate over 100%", [{ name: "GST", rateBp: 10_001, cascading: true }]],
    ["more than 10 rules", Array.from({ length: 11 }, () => ({ name: "X", rateBp: 1, cascading: false }))],
  ])("rejects %s", (_, input) => {
    expect(taxRulesInput.safeParse(input).success).toBe(false);
  });
});
