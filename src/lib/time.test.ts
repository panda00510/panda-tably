import { describe, expect, test } from "vitest";
import { isoWeekdayOf, timeToMinutes, zonedParts, zonedToUtc } from "./time";

describe("zonedToUtc", () => {
  test("Singapore is UTC+8 all year", () => {
    expect(zonedToUtc("2026-12-20", 19 * 60 + 30, "Asia/Singapore").toISOString()).toBe("2026-12-20T11:30:00.000Z");
  });

  test("minutes past 24h roll into the next day", () => {
    expect(zonedToUtc("2026-12-18", 26 * 60, "Asia/Singapore").toISOString()).toBe("2026-12-18T18:00:00.000Z");
  });

  test("handles daylight saving on both sides of the switch (New York)", () => {
    // 2026-03-08 美东 02:00 切到夏令时：之前 UTC-5，之后 UTC-4。
    expect(zonedToUtc("2026-03-07", 12 * 60, "America/New_York").toISOString()).toBe("2026-03-07T17:00:00.000Z");
    expect(zonedToUtc("2026-03-09", 12 * 60, "America/New_York").toISOString()).toBe("2026-03-09T16:00:00.000Z");
    // 当天跨过切换点：01:00 仍是 UTC-5，03:00 已是 UTC-4。
    expect(zonedToUtc("2026-03-08", 60, "America/New_York").toISOString()).toBe("2026-03-08T06:00:00.000Z");
    expect(zonedToUtc("2026-03-08", 180, "America/New_York").toISOString()).toBe("2026-03-08T07:00:00.000Z");
  });
});

describe("zonedParts", () => {
  test("reports local date, ISO weekday and minutes", () => {
    // UTC 周六 17:30 = 新加坡周日 01:30
    expect(zonedParts(new Date("2026-12-19T17:30:00Z"), "Asia/Singapore")).toEqual({
      date: "2026-12-20",
      isoWeekday: 7,
      minutes: 90,
      seconds: 0,
    });
  });
});

test("isoWeekdayOf and timeToMinutes", () => {
  expect(isoWeekdayOf("2026-12-21")).toBe(1); // 周一
  expect(isoWeekdayOf("2026-12-20")).toBe(7); // 周日
  expect(timeToMinutes("17:30")).toBe(1050);
  expect(timeToMinutes("02:00:00")).toBe(120);
});
