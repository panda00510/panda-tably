import { describe, expect, test } from "vitest";
import { localize, missingLocales } from "./localized-text";

describe("localize", () => {
  const dish = { en: "Chicken Rice", zh: "海南鸡饭" };

  test("returns the requested locale", () => {
    expect(localize(dish, "zh")).toBe("海南鸡饭");
    expect(localize(dish, "en")).toBe("Chicken Rice");
  });

  test("falls back to the default locale when a translation is missing", () => {
    expect(localize({ en: "Chicken Rice" }, "zh")).toBe("Chicken Rice");
  });

  test("treats blank strings as missing", () => {
    expect(localize({ en: "Chicken Rice", zh: "  " }, "zh")).toBe("Chicken Rice");
  });

  test("honours an explicit brand fallback locale", () => {
    expect(localize({ zh: "海南鸡饭", ms: "Nasi Ayam" }, "en", "zh")).toBe("海南鸡饭");
  });

  test("falls back to any available locale, even one not enabled in code", () => {
    expect(localize({ ms: "Nasi Ayam" }, "zh")).toBe("Nasi Ayam");
  });

  test("returns an empty string for empty or missing content", () => {
    expect(localize({}, "en")).toBe("");
    expect(localize(null, "en")).toBe("");
    expect(localize(undefined, "zh")).toBe("");
  });
});

describe("missingLocales", () => {
  test("lists enabled locales without a translation", () => {
    expect(missingLocales({ en: "Chicken Rice" })).toEqual(["zh"]);
    expect(missingLocales({ en: "Chicken Rice", zh: "海南鸡饭" })).toEqual([]);
    expect(missingLocales(null)).toEqual(["en", "zh"]);
  });
});
