import { describe, expect, test } from "vitest";
import type { WeeklyPeriod } from "@/modules/branches";
import { lostBookings, openDayOf, type Schedule } from "./hours-impact";

const SG = "Asia/Singapore";
const at = (local: string) => new Date(`${local}:00+08:00`);
const booking = (from: string, to: string) => ({ startAt: at(from), endAt: at(to) });
const everyDay = (opensAt: string, closesAt: string): WeeklyPeriod[] => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt, closesAt }));
const schedule = (weekly: WeeklyPeriod[], specials: Schedule["specials"] = []): Schedule => ({ weekly, specials });
const closed = (date: string) => ({ date, periods: [], note: "" });

const NOW = at("2030-03-10T12:00");
const lost = (b: ReturnType<typeof booking>, before: Schedule, after: Schedule) => lostBookings([b], before, after, SG, NOW).map((x) => x.date);

// 2030-03-15 是周五。
const dinner = booking("2030-03-15T19:00", "2030-03-15T20:30");
const allDay = schedule(everyDay("10:00", "22:00"));

describe("改营业时间后放不下的预订", () => {
  test("普通日：提前打烊到用餐结束之前算受影响，正好收在打烊那一刻不算", () => {
    expect(lost(dinner, allDay, schedule(everyDay("10:00", "20:00")))).toEqual(["2030-03-15"]);
    expect(lost(dinner, allDay, schedule(everyDay("10:00", "20:30")))).toEqual([]);
  });

  test("午市晚市两段：只砍掉晚市时午市的预订不受影响", () => {
    const lunch = booking("2030-03-15T12:00", "2030-03-15T13:30");
    const split = schedule([...everyDay("11:00", "14:00"), ...everyDay("18:00", "22:00")]);
    const lunchOnly = schedule(everyDay("11:00", "14:00"));
    expect(lost(lunch, split, lunchOnly)).toEqual([]);
    expect(lost(dinner, split, lunchOnly)).toEqual(["2030-03-15"]);
  });

  test("跨午夜：00:30 的预订属于前一天的营业日", () => {
    const late = booking("2030-03-16T00:30", "2030-03-16T01:30");
    const night = schedule(everyDay("18:00", "02:00"));
    expect(openDayOf(night, SG, late)).toBe("2030-03-15");
    // 周六休息不影响它，周五休息才影响。
    expect(lost(late, night, schedule(night.weekly as WeeklyPeriod[], [closed("2030-03-16")]))).toEqual([]);
    expect(lost(late, night, schedule(night.weekly as WeeklyPeriod[], [closed("2030-03-15")]))).toEqual(["2030-03-15"]);
  });

  test("特殊日期改休息、改短；删掉特殊日期回到每周时段", () => {
    const weekly = everyDay("10:00", "22:00");
    const short = { date: "2030-03-15", periods: [{ opensAt: "10:00", closesAt: "19:30" }], note: "" };
    const long = { date: "2030-03-15", periods: [{ opensAt: "10:00", closesAt: "23:59" }], note: "" };
    const veryLate = booking("2030-03-15T22:00", "2030-03-15T23:30");
    expect(lost(dinner, allDay, schedule(weekly, [closed("2030-03-15")]))).toEqual(["2030-03-15"]);
    expect(lost(dinner, allDay, schedule(weekly, [short]))).toEqual(["2030-03-15"]);
    expect(lost(veryLate, schedule(weekly, [long]), allDay)).toEqual(["2030-03-15"]);
    expect(lost(dinner, schedule(weekly, [closed("2030-03-15")]), allDay)).toEqual([]);
  });

  test("原本就在营业时间外的不算", () => {
    expect(lost(dinner, schedule(everyDay("10:00", "18:00")), schedule([]))).toEqual([]);
  });

  test("已开始的不算", () => {
    expect(lost(booking("2030-03-10T11:30", "2030-03-10T13:00"), allDay, schedule([]))).toEqual([]);
    expect(lost(booking("2030-03-10T12:00", "2030-03-10T13:30"), allDay, schedule([]))).toEqual([]);
  });
});
