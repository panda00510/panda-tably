import { describe, expect, test } from "vitest";
import { businessDays, findOverlap, isOpenAt, openIntervalsOn, resolveOpenIntervals, specialDatesSchema, weeklyHoursSchema, type WeeklyPeriod } from "./hours";

const SG = "Asia/Singapore";
const at = (iso: string) => new Date(iso); // 用带 +08:00 的本地时间写，读起来直观

// 夜宵店：周一到周四 11:30–23:00，周五 11:30–02:00（跨午夜），周六午市 + 晚市到 02:00，周日 22:00–03:00（跨到周一）。
const hours: WeeklyPeriod[] = [
  ...[1, 2, 3, 4].map((weekday) => ({ weekday, opensAt: "11:30", closesAt: "23:00" })),
  { weekday: 5, opensAt: "11:30", closesAt: "02:00" },
  { weekday: 6, opensAt: "11:30", closesAt: "14:30" },
  { weekday: 6, opensAt: "17:30", closesAt: "02:00" },
  { weekday: 7, opensAt: "22:00", closesAt: "03:00" },
];

describe("openIntervalsOn", () => {
  test("a cross-midnight period belongs to the day it opens and ends the next morning", () => {
    // 2026-12-18 是周五
    expect(openIntervalsOn(hours, "2026-12-18", SG)).toEqual([
      { start: at("2026-12-18T11:30:00+08:00"), end: at("2026-12-19T02:00:00+08:00") },
    ]);
  });

  test("lunch and dinner come back sorted; Saturday does not include Friday's spill-over", () => {
    expect(openIntervalsOn(hours, "2026-12-19", SG)).toEqual([
      { start: at("2026-12-19T11:30:00+08:00"), end: at("2026-12-19T14:30:00+08:00") },
      { start: at("2026-12-19T17:30:00+08:00"), end: at("2026-12-20T02:00:00+08:00") },
    ]);
  });

  test("Sunday's late period runs into Monday", () => {
    expect(openIntervalsOn(hours, "2026-12-20", SG)).toEqual([
      { start: at("2026-12-20T22:00:00+08:00"), end: at("2026-12-21T03:00:00+08:00") },
    ]);
  });

  test("a day without periods is closed", () => {
    expect(openIntervalsOn([{ weekday: 1, opensAt: "10:00", closesAt: "18:00" }], "2026-12-22", SG)).toEqual([]);
  });
});

describe("isOpenAt", () => {
  test.each([
    ["Friday 23:59", "2026-12-18T23:59:00+08:00", true],
    ["Saturday 01:30, still Friday's period", "2026-12-19T01:30:00+08:00", true],
    ["Saturday 02:00 sharp, closed (end is exclusive)", "2026-12-19T02:00:00+08:00", false],
    ["Saturday 03:00, gap before lunch", "2026-12-19T03:00:00+08:00", false],
    ["Saturday 15:00, between lunch and dinner", "2026-12-19T15:00:00+08:00", false],
    ["Saturday 17:30 sharp, dinner opens (start is inclusive)", "2026-12-19T17:30:00+08:00", true],
    ["Monday 02:30, Sunday's period wraps into the new week", "2026-12-21T02:30:00+08:00", true],
    ["Monday 03:00, closed", "2026-12-21T03:00:00+08:00", false],
    ["Thursday 23:30, Mon–Thu close at 23:00", "2026-12-17T23:30:00+08:00", false],
  ])("%s → %s", (_label, iso, expected) => {
    expect(isOpenAt(hours, at(iso), SG)).toBe(expected);
  });
});

describe("findOverlap / weeklyHoursSchema", () => {
  test("the sample week is valid", () => {
    expect(findOverlap(hours)).toBeNull();
    expect(weeklyHoursSchema.safeParse(hours).success).toBe(true);
  });

  test("a cross-midnight period clashing with the next morning is rejected", () => {
    const clash = findOverlap([
      { weekday: 5, opensAt: "18:00", closesAt: "02:00" },
      { weekday: 6, opensAt: "01:00", closesAt: "10:00" },
    ]);
    expect(clash?.map((p) => p.weekday)).toEqual([5, 6]);
  });

  test("Sunday night wrapping into Monday morning is checked too", () => {
    expect(
      findOverlap([
        { weekday: 7, opensAt: "22:00", closesAt: "03:00" },
        { weekday: 1, opensAt: "02:00", closesAt: "05:00" },
      ]),
    ).not.toBeNull();
  });

  test("a long period covering two short ones is caught", () => {
    expect(
      findOverlap([
        { weekday: 2, opensAt: "08:00", closesAt: "22:00" },
        { weekday: 2, opensAt: "09:00", closesAt: "10:00" },
        { weekday: 2, opensAt: "12:00", closesAt: "13:00" },
      ]),
    ).not.toBeNull();
  });

  test("back-to-back periods do not overlap", () => {
    expect(
      findOverlap([
        { weekday: 3, opensAt: "11:00", closesAt: "15:00" },
        { weekday: 3, opensAt: "15:00", closesAt: "22:00" },
      ]),
    ).toBeNull();
  });

  test("schema rejects bad input with a readable reason", () => {
    expect(weeklyHoursSchema.safeParse([{ weekday: 8, opensAt: "10:00", closesAt: "12:00" }]).success).toBe(false);
    expect(weeklyHoursSchema.safeParse([{ weekday: 1, opensAt: "25:00", closesAt: "12:00" }]).success).toBe(false);
    expect(weeklyHoursSchema.safeParse([{ weekday: 1, opensAt: "10:00:30", closesAt: "12:00" }]).success).toBe(false);
    expect(weeklyHoursSchema.safeParse([{ weekday: 1, opensAt: "10:00", closesAt: "10:00" }]).success).toBe(false);
    const overlap = weeklyHoursSchema.safeParse([
      { weekday: 1, opensAt: "10:00", closesAt: "14:00" },
      { weekday: 1, opensAt: "13:00", closesAt: "18:00" },
    ]);
    expect(overlap.success).toBe(false);
    expect(overlap.error?.issues[0]?.message).toMatch(/Overlapping periods/);
  });
});

describe("special dates", () => {
  test("a special date replaces that day's weekly hours; other days keep theirs", () => {
    // 2026-12-18 是周五（每周 11:30–02:00）：改成只开午市。
    const special = { periods: [{ opensAt: "12:00", closesAt: "14:00" }] };
    expect(resolveOpenIntervals(hours, special, "2026-12-18", SG)).toEqual([
      { start: at("2026-12-18T12:00:00+08:00"), end: at("2026-12-18T14:00:00+08:00") },
    ]);
    expect(resolveOpenIntervals(hours, undefined, "2026-12-18", SG)).toEqual(openIntervalsOn(hours, "2026-12-18", SG));
  });

  test("no periods means closed all day, even when the weekday normally opens", () => {
    expect(resolveOpenIntervals(hours, { periods: [] }, "2026-12-18", SG)).toEqual([]);
  });

  test("a special period past midnight belongs to its start date and ends the next morning", () => {
    expect(resolveOpenIntervals([], { periods: [{ opensAt: "20:00", closesAt: "01:30" }] }, "2026-12-31", SG)).toEqual([
      { start: at("2026-12-31T20:00:00+08:00"), end: at("2027-01-01T01:30:00+08:00") },
    ]);
  });

  test("the special date is read in the branch's own time zone", () => {
    // 纽约 12:00 = 新加坡次日 01:00；同一个本地日期字符串在两个时区是不同的瞬间。
    const periods = [{ opensAt: "12:00", closesAt: "13:00" }];
    expect(resolveOpenIntervals([], { periods }, "2026-12-18", "America/New_York")[0]?.start).toEqual(at("2026-12-18T17:00:00Z"));
    expect(resolveOpenIntervals([], { periods }, "2026-12-18", SG)[0]?.start).toEqual(at("2026-12-18T04:00:00Z"));
  });

  test("schema accepts closed days and overnight periods, rejects bad dates, duplicates and overlaps", () => {
    const ok = (e: unknown) => specialDatesSchema.safeParse(e).success;
    expect(ok([{ date: "2026-12-25", periods: [] }])).toBe(true);
    expect(ok([{ date: "2026-12-31", periods: [{ opensAt: "20:00", closesAt: "01:30" }], note: "NYE" }])).toBe(true);
    expect(ok([{ date: "2026-02-30", periods: [] }])).toBe(false);
    expect(ok([{ date: "25/12/2026", periods: [] }])).toBe(false);
    expect(ok([{ date: "2026-12-25", periods: [] }, { date: "2026-12-25", periods: [] }])).toBe(false);
    expect(ok([{ date: "2026-12-25", periods: [{ opensAt: "10:00", closesAt: "14:00" }, { opensAt: "13:00", closesAt: "18:00" }] }])).toBe(false);
    // 前一段跨午夜到次日 02:00，后一段当天 01:00 开——按「同一个营业日」算，01:00 在前一段开始之前，不重叠。
    expect(ok([{ date: "2026-12-25", periods: [{ opensAt: "18:00", closesAt: "02:00" }, { opensAt: "00:30", closesAt: "01:30" }] }])).toBe(true);
    expect(ok([{ date: "2026-12-25", periods: [{ opensAt: "10:00", closesAt: "10:00" }] }])).toBe(false);
    expect(ok([{ date: "2026-12-25", periods: Array.from({ length: 5 }, (_, i) => ({ opensAt: `${String(i * 4).padStart(2, "0")}:00`, closesAt: `${String(i * 4 + 1).padStart(2, "0")}:00` })) }])).toBe(false);
    expect(ok([{ date: "2026-12-25", periods: [], note: "x".repeat(81) }])).toBe(false);
  });
});

describe("businessDays", () => {
  const late = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "18:00", closesAt: "02:00" }));
  const iso = (days: ReturnType<typeof businessDays>) => days.map((d) => [d.day, d.from.toISOString(), d.to.toISOString()]);
  const hours = (d: { from: Date; to: Date }) => (d.to.getTime() - d.from.getTime()) / 3_600_000;

  test("the after-midnight stretch belongs to the evening before; days tile with no gap or overlap", () => {
    expect(iso(businessDays(late, [], "Asia/Singapore", "2026-12-17", "2026-12-18"))).toEqual([
      ["2026-12-17", "2026-12-16T18:00:00.000Z", "2026-12-17T18:00:00.000Z"],
      ["2026-12-18", "2026-12-17T18:00:00.000Z", "2026-12-18T18:00:00.000Z"],
    ]);
    // 特殊日期：17 日休息 → 18 日从自己的 0 点开始
    expect(iso(businessDays(late, [{ date: "2026-12-17", periods: [], note: "" }], "Asia/Singapore", "2026-12-18", "2026-12-18"))[0]![1]).toBe("2026-12-17T16:00:00.000Z");
  });

  test("daylight saving: a business day is 23 or 25 hours when the clock jumps, and still tiles", () => {
    for (const [from, to, lengths] of [
      ["2026-03-07", "2026-03-09", [23, 24, 24]], // 3 月 8 日凌晨 2 点跳到 3 点，落在 3 月 7 日营业日里
      ["2026-10-31", "2026-11-02", [25, 24, 24]], // 11 月 1 日凌晨 2 点退回 1 点
    ] as const) {
      const days = businessDays(late, [], "America/New_York", from, to);
      expect(days.map(hours)).toEqual(lengths);
      for (let i = 1; i < days.length; i++) expect(days[i]!.from).toEqual(days[i - 1]!.to);
    }
    const plain = businessDays([], [], "America/New_York", "2026-03-08", "2026-03-08");
    expect(plain.map(hours)).toEqual([23]);
  });
});
