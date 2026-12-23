import { describe, expect, test } from "vitest";
import { businessDays, findOverlap, isOpenAt, openIntervalsOn, resolveOpenIntervals, specialDatesSchema, weeklyHoursSchema, type WeeklyPeriod } from "./hours";
import { addDays } from "@/lib/time";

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
  const every = (opensAt: string, closesAt: string) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt, closesAt }));
  const late = every("18:00", "02:00");
  const off = (date: string) => ({ date, periods: [], note: "" });
  const hours = (d: { from: Date; to: Date }) => (d.to.getTime() - d.from.getTime()) / 3_600_000;
  /** 第 17 日（周四）这个营业日在哪里结束，写成 +08:00 的本地时间。 */
  const endOf17 = (weekly: WeeklyPeriod[], specials: Parameters<typeof businessDays>[1] = []) => businessDays(weekly, specials, SG, "2026-12-17", "2026-12-17")[0]!.to;
  const sg = (day: string, time: string) => at(`2026-12-${day}T${time}+08:00`);

  test("ends 3 hours after the last closing time, never before midnight (D38)", () => {
    expect(endOf17(every("11:00", "01:00"))).toEqual(sg("18", "04:00"));
    expect(endOf17(every("11:00", "23:30"))).toEqual(sg("18", "02:30"));
    expect(endOf17(every("11:00", "21:00"))).toEqual(sg("18", "00:00")); // 21:00 + 3h 正好是 0 点
    expect(endOf17(every("11:00", "15:00"))).toEqual(sg("18", "00:00"));
    expect(endOf17([])).toEqual(sg("18", "00:00"));
    expect(endOf17(late)).toEqual(sg("18", "05:00"));
    // 休息日照样在 0 点切换，除非前一天的宽限伸了进来
    expect(endOf17(every("11:00", "23:30"), [off("2026-12-17")])).toEqual(sg("18", "00:00"));
    expect(endOf17(every("11:00", "23:30"), [off("2026-12-18")])).toEqual(sg("18", "02:30"));
  });

  test("never later than the next day's first opening; a 24-hour branch still switches at midnight", () => {
    expect(endOf17(every("00:00", "23:59"))).toEqual(sg("18", "00:00"));
    expect(endOf17(every("06:00", "04:00"))).toEqual(sg("18", "06:00"));
    // 次日特殊时段在前一天打烊之前就开门了：以开门为界
    expect(endOf17(late, [{ date: "2026-12-18", periods: [{ opensAt: "01:00", closesAt: "15:00" }], note: "" }])).toEqual(sg("18", "01:00"));
  });

  test("property: days are gapless, never negative, the same whatever range is asked, and keep bookings on their day", () => {
    // 固定种子的小随机数：失败了能原样复现。
    let seed = 20261223;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const period = () => {
      const open = random(96) * 15;
      return { opensAt: hhmm(open), closesAt: hhmm((open + 15 + random(95) * 15) % 1440) };
    };
    const zones = [SG, "America/New_York", "Asia/Kathmandu"];
    // 2026 年纽约 3 月 8 日、11 月 1 日换时
    const starts = ["2026-03-04", "2026-10-28", "2026-12-28"];
    for (let round = 0; round < 600; round++) {
      const zone = zones[round % 3]!;
      const first = starts[random(3)]!;
      const dates = Array.from({ length: 9 }, (_, i) => addDays(first, i));
      const weekly = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => (random(4) === 0 ? [] : [{ weekday, ...period() }]));
      const specials = dates.filter(() => random(5) === 0).map((date) => ({ date, periods: random(2) ? [] : [period()], note: "" }));
      const days = businessDays(weekly, specials, zone, dates[0]!, dates[8]!);
      const context = JSON.stringify({ zone, first, weekly, specials });
      for (const [i, d] of days.entries()) {
        expect(d.to.getTime(), context).toBeGreaterThanOrEqual(d.from.getTime());
        if (i > 0) expect(d.from, context).toEqual(days[i - 1]!.to);
        expect(businessDays(weekly, specials, zone, d.day, d.day)[0], context).toEqual(d);
      }
      // 正常的营业时间（当天打烊早于次日开门）里发生的事不换天
      for (const [i, d] of days.slice(0, -1).entries()) {
        const own = resolveOpenIntervals(weekly, specials.find((s) => s.date === d.day), d.day, zone);
        const next = resolveOpenIntervals(weekly, specials.find((s) => s.date === days[i + 1]!.day), days[i + 1]!.day, zone);
        const previous = i > 0 ? resolveOpenIntervals(weekly, specials.find((s) => s.date === days[i - 1]!.day), days[i - 1]!.day, zone) : null;
        if (!previous || !own[0] || (next[0] && own[own.length - 1]!.end > next[0].start) || previous.some((p) => p.end > own[0]!.start)) continue;
        for (const interval of own) {
          expect(interval.start.getTime(), context).toBeGreaterThanOrEqual(d.from.getTime());
          expect(interval.end.getTime(), context).toBeLessThanOrEqual(d.to.getTime());
        }
      }
    }
  });

  test("daylight saving: a business day is 23 or 25 hours when the clock jumps", () => {
    for (const [from, to, lengths] of [
      ["2026-03-07", "2026-03-09", [23, 24, 24]], // 3 月 8 日凌晨 2 点跳到 3 点，落在 3 月 7 日营业日里
      ["2026-10-31", "2026-11-02", [25, 24, 24]], // 11 月 1 日凌晨 2 点退回 1 点
    ] as const) {
      expect(businessDays(late, [], "America/New_York", from, to).map(hours)).toEqual(lengths);
    }
    expect(businessDays([], [], "America/New_York", "2026-03-08", "2026-03-08").map(hours)).toEqual([23]);
  });
});
