import { describe, expect, test } from "vitest";
import { getAvailableSlots, type AvailabilityInput, type BookingRules } from "./availability";

const SG = "Asia/Singapore";
const at = (iso: string) => new Date(iso); // 一律带 +08:00 写，读起来是门店本地时间
const hhmm = (ds: Date[]) =>
  ds.map((d) => new Intl.DateTimeFormat("en-GB", { timeZone: SG, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d));

const rules: BookingRules = {
  slotMinutes: 30,
  durationMinutes: 90,
  minLeadMinutes: 60,
  maxDaysAhead: 30,
  minParty: 1,
  maxParty: 10,
};

/** 默认场景：2026-12-18（周五）晚市 18:00–22:00，两张桌（2 人、4 人），现在是 12 月 16 日中午。 */
const base: AvailabilityInput = {
  date: "2026-12-18",
  partySize: 2,
  timeZone: SG,
  now: at("2026-12-16T12:00:00+08:00"),
  rules,
  intervals: [{ start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-18T22:00:00+08:00") }],
  tables: [
    { id: 1, capacity: 2 },
    { id: 2, capacity: 4 },
  ],
  blocks: [],
};
const run = (patch: Partial<AvailabilityInput>) => getAvailableSlots({ ...base, ...patch });

describe("getAvailableSlots", () => {
  test("slots step from opening; the last start leaves the full dining duration before closing", () => {
    // 22:00 打烊、用餐 90 分钟 → 最晚 20:30 入座；21:00、21:30 会吃到打烊之后。
    expect(hhmm(run({}))).toEqual(["18:00", "18:30", "19:00", "19:30", "20:00", "20:30"]);
  });

  test("a closing time shorter than the dining duration yields no slots", () => {
    expect(run({ intervals: [{ start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-18T19:00:00+08:00") }] })).toEqual([]);
  });

  test("lunch and dinner intervals are merged in order, and a slot never straddles the gap between them", () => {
    const slots = run({
      intervals: [
        { start: at("2026-12-18T17:30:00+08:00"), end: at("2026-12-18T19:30:00+08:00") },
        { start: at("2026-12-18T11:30:00+08:00"), end: at("2026-12-18T13:30:00+08:00") },
      ],
    });
    expect(hhmm(slots)).toEqual(["11:30", "12:00", "17:30", "18:00"]);
  });

  test("crossing midnight: a Friday 18:00-02:00 interval offers 00:00-00:30 slots dated Saturday", () => {
    const slots = run({ intervals: [{ start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-19T02:00:00+08:00") }] });
    expect(hhmm(slots).slice(-4)).toEqual(["23:00", "23:30", "00:00", "00:30"]);
    expect(slots.at(-1)).toEqual(at("2026-12-19T00:30:00+08:00"));
  });

  test("a block spilling in from the previous night still blocks the table (blocks are absolute instants)", () => {
    const slots = run({
      partySize: 4,
      intervals: [{ start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-19T02:00:00+08:00") }],
      blocks: [{ tableId: 2, start: at("2026-12-18T23:30:00+08:00"), end: at("2026-12-19T01:00:00+08:00") }],
    });
    // 4 人只能坐 2 号桌，23:30–01:00 被占。22:00 的用餐 [22:00,23:30) 与它首尾相接，可订；
    // 22:30–00:30 的用餐都与它相交；01:00 起超过 02:00 打烊。
    expect(hhmm(slots)).toEqual(["18:00", "18:30", "19:00", "19:30", "20:00", "20:30", "21:00", "21:30", "22:00"]);
  });

  test("fully booked: every table blocked across the whole evening gives no slots", () => {
    const whole = { start: at("2026-12-18T17:00:00+08:00"), end: at("2026-12-18T23:00:00+08:00") };
    expect(run({ blocks: [{ tableId: 1, ...whole }, { tableId: 2, ...whole }] })).toEqual([]);
  });

  test("one table taken: the other table keeps the slot open; blocks are half-open at both ends", () => {
    const slots = run({
      // 1 号桌 19:30–21:00 被占；2 号桌空。2 人仍可订所有时段。
      blocks: [{ tableId: 1, start: at("2026-12-18T19:30:00+08:00"), end: at("2026-12-18T21:00:00+08:00") }],
    });
    expect(slots).toHaveLength(6);
    // 只剩 1 号桌时：18:00 的用餐 [18:00,19:30) 与 block 首尾相接，可订；18:30–20:30 与 block 重叠；21:00 起超过打烊。
    const only1 = run({
      tables: [{ id: 1, capacity: 2 }],
      blocks: [{ tableId: 1, start: at("2026-12-18T19:30:00+08:00"), end: at("2026-12-18T21:00:00+08:00") }],
    });
    expect(hhmm(only1)).toEqual(["18:00"]);
  });

  test("a block that ends exactly at the slot start does not conflict", () => {
    const slots = run({
      tables: [{ id: 1, capacity: 2 }],
      blocks: [{ tableId: 1, start: at("2026-12-18T17:00:00+08:00"), end: at("2026-12-18T19:00:00+08:00") }],
    });
    expect(hhmm(slots)).toEqual(["19:00", "19:30", "20:00", "20:30"]);
  });

  test("turnover buffer extends the table hold: a slot ending right at the next block is rejected", () => {
    const blocks = [{ tableId: 1, start: at("2026-12-18T19:30:00+08:00"), end: at("2026-12-18T21:00:00+08:00") }];
    const tables = [{ id: 1, capacity: 2 }];
    expect(hhmm(run({ tables, blocks }))).toEqual(["18:00"]);
    expect(hhmm(run({ tables, blocks, rules: { ...rules, turnoverMinutes: 15 } }))).toEqual([]);
  });

  test("lead time: slots earlier than now + lead are dropped; exactly at the cutoff is kept", () => {
    const slots = run({ date: "2026-12-16", now: at("2026-12-16T17:00:00+08:00"), intervals: [{ start: at("2026-12-16T18:00:00+08:00"), end: at("2026-12-16T22:00:00+08:00") }] });
    // 17:00 + 60 分钟 = 18:00，刚好可订。
    expect(hhmm(slots)[0]).toBe("18:00");
    const later = run({ date: "2026-12-16", now: at("2026-12-16T17:01:00+08:00"), intervals: [{ start: at("2026-12-16T18:00:00+08:00"), end: at("2026-12-16T22:00:00+08:00") }] });
    expect(hhmm(later)[0]).toBe("18:30");
  });

  test("lead time past the last slot, and dates in the past, give nothing", () => {
    expect(run({ date: "2026-12-16", now: at("2026-12-16T20:00:00+08:00"), intervals: [{ start: at("2026-12-16T18:00:00+08:00"), end: at("2026-12-16T22:00:00+08:00") }] })).toEqual([]);
    expect(run({ date: "2026-12-15", intervals: [{ start: at("2026-12-15T18:00:00+08:00"), end: at("2026-12-15T22:00:00+08:00") }] })).toEqual([]);
  });

  test("after midnight, yesterday's overnight interval still offers the slots that have not passed", () => {
    const night = { date: "2026-12-15", intervals: [{ start: at("2026-12-15T18:00:00+08:00"), end: at("2026-12-16T03:00:00+08:00") }] };
    expect(hhmm(run({ ...night, now: at("2026-12-16T00:00:00+08:00") }))).toEqual(["01:00", "01:30"]);
    expect(run({ ...night, now: at("2026-12-17T00:00:00+08:00") })).toEqual([]);
  });

  test("max days ahead: the last allowed day is bookable, the day after is not", () => {
    const day = (date: string) => ({ date, intervals: [{ start: at(`${date}T18:00:00+08:00`), end: at(`${date}T22:00:00+08:00`) }] });
    const r = { ...rules, maxDaysAhead: 2 };
    expect(run({ ...day("2026-12-18"), rules: r })).not.toEqual([]); // 今天 12-16，+2 天
    expect(run({ ...day("2026-12-19"), rules: r })).toEqual([]);
  });

  test("time zone: 'today' is the store's local date, not the UTC date", () => {
    // 12-16 17:00Z = 新加坡 12-17 01:00。门店的今天是 12-17：maxDaysAhead=0 时订 12-17 可以，订 12-16 不行；
    // 若误按 UTC 日期算，结果会反过来。
    const now = at("2026-12-17T01:00:00+08:00");
    expect(now.toISOString()).toBe("2026-12-16T17:00:00.000Z");
    const day = (date: string) => ({ date, now, rules: { ...rules, maxDaysAhead: 0 }, intervals: [{ start: at(`${date}T18:00:00+08:00`), end: at(`${date}T22:00:00+08:00`) }] });
    expect(run(day("2026-12-17"))).not.toEqual([]);
    expect(run(day("2026-12-16"))).toEqual([]);
    expect(run(day("2026-12-18"))).toEqual([]);
  });

  test("time zone: a US store behind UTC uses its own local today", () => {
    // 纽约 12-16 20:00 = UTC 12-17 01:00。本地今天是 12-16；若误用 UTC 日期，12-16 会被当成「过去」。
    const now = new Date("2026-12-17T01:00:00Z");
    const evening = (startUtc: string) => {
      const start = new Date(startUtc);
      return [{ start, end: new Date(start.getTime() + 3 * 3600_000) }];
    };
    const ny = { timeZone: "America/New_York", now, rules: { ...rules, maxDaysAhead: 0, minLeadMinutes: 0 } };
    expect(run({ ...ny, date: "2026-12-16", intervals: evening("2026-12-17T01:30:00Z") })).not.toEqual([]);
    expect(run({ ...ny, date: "2026-12-17", intervals: evening("2026-12-18T01:30:00Z") })).toEqual([]);
  });

  test("party size: larger than every table, below min, above max, and non-integers all give nothing", () => {
    expect(run({ partySize: 5 })).toEqual([]); // 最大桌 4 人
    expect(run({ partySize: 0 })).toEqual([]);
    expect(run({ partySize: 11, tables: [{ id: 9, capacity: 20 }] })).toEqual([]); // 超过 maxParty
    expect(run({ partySize: 1.5 })).toEqual([]);
    expect(run({ partySize: Number.NaN })).toEqual([]);
  });

  test("party size picks only tables that fit: 3 guests cannot use the 2-seat table", () => {
    const slots = run({
      partySize: 3,
      blocks: [{ tableId: 2, start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-18T19:30:00+08:00") }],
    });
    expect(hhmm(slots)).toEqual(["19:30", "20:00", "20:30"]);
  });

  test("closed day (no intervals), no tables, malformed date: empty, never throws", () => {
    expect(run({ intervals: [] })).toEqual([]);
    expect(run({ tables: [] })).toEqual([]);
    expect(run({ date: "tomorrow" })).toEqual([]);
  });

  test("overlapping intervals from a bad override do not produce duplicate slots", () => {
    const slots = run({
      intervals: [
        { start: at("2026-12-18T18:00:00+08:00"), end: at("2026-12-18T21:00:00+08:00") },
        { start: at("2026-12-18T18:30:00+08:00"), end: at("2026-12-18T21:00:00+08:00") },
      ],
    });
    expect(hhmm(slots)).toEqual(["18:00", "18:30", "19:00", "19:30"]);
  });

  test("non-positive slot or duration is a programming error and throws (would otherwise loop forever)", () => {
    expect(() => run({ rules: { ...rules, slotMinutes: 0 } })).toThrow(RangeError);
    expect(() => run({ rules: { ...rules, durationMinutes: -5 } })).toThrow(RangeError);
  });
});
