import { describe, expect, test } from "vitest";
import { MAX_RANGE_DAYS, resolveRange, todayIn } from "./range";

const TODAY = "2026-12-17";

describe("resolveRange", () => {
  test("presets count calendar days back from today, inclusive", () => {
    expect(resolveRange({ range: "today" }, TODAY)).toMatchObject({ preset: "today", from: TODAY, to: TODAY, days: [TODAY], problem: null });
    const week = resolveRange({ range: "7d" }, TODAY);
    expect([week.from, week.to, week.days.length]).toEqual(["2026-12-11", TODAY, 7]);
    const month = resolveRange({ range: "30d" }, TODAY);
    expect([month.from, month.to, month.days.length]).toEqual(["2026-11-18", TODAY, 30]);
  });

  test("month and year boundaries and leap day", () => {
    expect(resolveRange({ range: "7d" }, "2027-01-02").from).toBe("2026-12-27");
    expect(resolveRange({ range: "7d" }, "2028-03-02").days).toContain("2028-02-29");
  });

  test("no range / unknown range means the last 7 days", () => {
    expect(resolveRange({}, TODAY)).toMatchObject({ preset: "7d", problem: null });
    expect(resolveRange({ range: "forever" }, TODAY).preset).toBe("7d");
    expect(resolveRange({ range: ["7d", "30d"] }, TODAY).preset).toBe("7d");
  });

  test("a valid custom range is kept as written; a single day is fine", () => {
    const r = resolveRange({ range: "custom", from: "2026-12-01", to: "2026-12-05" }, TODAY);
    expect(r).toMatchObject({ preset: "custom", from: "2026-12-01", to: "2026-12-05", problem: null });
    expect(r.days).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    expect(resolveRange({ range: "custom", from: "2026-12-01", to: "2026-12-01" }, TODAY).days).toHaveLength(1);
  });

  test("bad custom input falls back to the last 7 days and says why", () => {
    for (const bad of [
      { from: "2026-12-05", to: "2026-12-01" }, // 颠倒
      { from: "2026-02-30", to: "2026-03-05" }, // 日历上没有这天
      { from: "yesterday", to: "today" },
      { from: "2026-12-01" }, // 缺 to
      { from: ["2026-12-01"], to: "2026-12-05" },
      { from: "2026-13-45", to: "2026-12-05" }, // 以前直接抛错
      { from: "0000-01-01", to: "0000-01-02" },
    ]) {
      expect(resolveRange({ range: "custom", ...bad }, TODAY)).toMatchObject({ preset: "7d", from: "2026-12-11", to: TODAY, problem: "invalid" });
    }
  });

  test(`a custom range is limited to ${MAX_RANGE_DAYS} days`, () => {
    expect(resolveRange({ range: "custom", from: "2026-09-16", to: "2026-12-17" }, TODAY)).toMatchObject({ preset: "7d", problem: "tooLong" }); // 93 天
    expect(resolveRange({ range: "custom", from: "2026-09-17", to: "2026-12-17" }, TODAY)).toMatchObject({ preset: "custom", problem: null }); // 正好 92 天
    // 以前先把每一天展开再数：几千年的范围能把进程内存撑爆。
    expect(resolveRange({ range: "custom", from: "2000-01-01", to: "2099-12-31" }, TODAY)).toMatchObject({ problem: "tooLong" });
  });
});

describe("todayIn", () => {
  test("the reference day follows the reference zone, not UTC", () => {
    const instant = new Date("2026-12-16T17:30:00Z");
    expect(todayIn("Asia/Singapore", instant)).toBe("2026-12-17");
    expect(todayIn("UTC", instant)).toBe("2026-12-16");
  });
});
