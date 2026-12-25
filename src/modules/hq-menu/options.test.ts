import { describe, expect, test } from "vitest";
import { optionGroupsInput, priceSelection, type OptionGroup } from "./options";

const groups: OptionGroup[] = [
  { id: "spice", name: { en: "Spice" }, minSelect: 1, maxSelect: 1, options: [
    { id: "mild", name: { en: "Mild" }, priceDeltaCents: 0 },
    { id: "hot", name: { en: "Hot" }, priceDeltaCents: 0 },
  ] },
  { id: "addon", name: { en: "Add-ons" }, minSelect: 0, maxSelect: 2, options: [
    { id: "egg", name: { en: "Egg" }, priceDeltaCents: 120 },
    { id: "meat", name: { en: "Meat" }, priceDeltaCents: 350 },
    { id: "tofu", name: { en: "Tofu" }, priceDeltaCents: 100 },
  ] },
];

describe("priceSelection", () => {
  test.each([
    ["required pick only", { spice: ["mild"] }, { ok: true, deltaCents: 0 }],
    ["add-ons are summed", { spice: ["hot"], addon: ["egg", "meat"] }, { ok: true, deltaCents: 470 }],
    ["missing required group", { addon: ["egg"] }, { ok: false, groupId: "spice" }],
    ["too many picks", { spice: ["mild"], addon: ["egg", "meat", "tofu"] }, { ok: false, groupId: "addon" }],
    ["two picks in a single-choice group", { spice: ["mild", "hot"] }, { ok: false, groupId: "spice" }],
    ["same option twice", { spice: ["mild"], addon: ["egg", "egg"] }, { ok: false, groupId: "addon" }],
    ["option from another group", { spice: ["egg"] }, { ok: false, groupId: "spice" }],
    ["unknown group", { spice: ["mild"], sauce: ["x"] }, { ok: false, groupId: "sauce" }],
    // 弹层里勾了又取消会留下空数组；总部随后删掉这一组，客人什么都没选它，照样能下单。
    ["removed group with nothing picked", { spice: ["mild"], sauce: [] }, { ok: true, deltaCents: 0 }],
  ])("%s", (_, selected, expected) => {
    expect(priceSelection(groups, selected)).toEqual(expected);
  });

  test("an item without options accepts only an empty selection", () => {
    expect(priceSelection([], {})).toEqual({ ok: true, deltaCents: 0 });
  });
});

describe("optionGroupsInput", () => {
  const option = (en: string, extra = {}) => ({ name: { en }, ...extra });

  test("assigns ids to new groups and options and keeps existing ones", () => {
    const [g] = optionGroupsInput.parse([
      { id: "keepme", name: { en: "Size" }, minSelect: 1, options: [option("S", { id: "small" }), option("L", { priceDeltaCents: 200 })] },
    ]);
    expect(g!.id).toBe("keepme");
    expect(g!.maxSelect).toBe(1);
    expect(g!.options[0]!.id).toBe("small");
    expect(g!.options[1]!.id).toMatch(/^[a-z0-9]{12}$/);
    expect(g!.options[1]!.priceDeltaCents).toBe(200);
  });

  test.each([
    ["min above max", [{ name: { en: "G" }, minSelect: 2, maxSelect: 1, options: [option("a"), option("b")] }]],
    ["max above option count", [{ name: { en: "G" }, maxSelect: 3, options: [option("a"), option("b")] }]],
    ["no options", [{ name: { en: "G" }, options: [] }]],
    ["nameless option", [{ name: { en: "G" }, options: [{ name: { en: " " } }] }]],
    ["negative price", [{ name: { en: "G" }, options: [option("a", { priceDeltaCents: -1 })] }]],
    ["duplicate ids", [{ id: "x", name: { en: "G" }, options: [option("a", { id: "x" })] }]],
  ])("rejects %s", (_, input) => {
    expect(optionGroupsInput.safeParse(input).success).toBe(false);
  });
});
