import { expect, test } from "vitest";
import { isMissingIn, itemTexts, missingCount, missingLocales } from "./translations";

test("a text is missing in a language only when another language has it", () => {
  expect(isMissingIn({ en: "Rice" }, "zh")).toBe(true);
  expect(isMissingIn({ en: "Rice", zh: " " }, "zh")).toBe(true);
  expect(isMissingIn({ en: "Rice", zh: "饭" }, "zh")).toBe(false);
  expect(isMissingIn({}, "zh")).toBe(false); // 没写描述不算缺译
  expect(isMissingIn(undefined, "zh")).toBe(false);
});

test("counts every guest-facing text of a dish", () => {
  const texts = itemTexts({
    name: { en: "Laksa", zh: "叻沙" },
    description: { en: "Coconut broth" },
    optionGroups: [{ name: { en: "Spice", zh: "辣度" }, options: [{ name: { en: "Mild" } }, { name: { en: "Hot", zh: "辣" } }] }],
  });
  expect(missingCount(texts, "zh")).toBe(2);
  expect(missingCount(texts, "en")).toBe(0);
  expect(missingLocales(texts, ["en", "zh"])).toEqual(["zh"]);
});
