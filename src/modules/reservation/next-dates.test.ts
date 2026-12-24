import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createBlock, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceSpecialDates, replaceWeeklyHours, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { DEFAULT_BOOKING_RULES } from "./rules";
import { getNextAvailableDates } from "./next-dates";
import { getBranchAvailability, updateBookingRules } from "./service";
import { addDays } from "@/lib/time";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

afterAll(async () => {
  const tables = branchIds.length ? await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds)) : [];
  if (tables.length)
    await db.delete(tableBlocks).where(
      inArray(
        tableBlocks.tableId,
        tables.map((t) => t.id),
      ),
    );
  for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一

test("skips closed days, full days and days beyond the booking window; returns ascending local dates after the given one", async () => {
  const branch = await createBranch({ slug: `next-${suffix}`, name: { en: "Next dates" } });
  branchIds.push(branch.id);
  // 每天 18:00–20:00 营业，用餐 60 分钟，最多提前 5 天（12-15 … 12-19），一张 2 人桌。
  await replaceWeeklyHours(branch.id, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "18:00", closesAt: "20:00" })));
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, maxDaysAhead: 5 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const table = await createTable(branch.id, { areaId: area.id, code: "T1", capacityMax: 2 });
  await replaceSpecialDates(branch.id, [{ date: "2026-12-15", periods: [], note: "" }], NOW); // 12-15 休息
  await createBlock({ tableId: table.id, start: new Date("2026-12-16T18:00:00+08:00"), end: new Date("2026-12-16T20:00:00+08:00"), source: "walk_in" }); // 12-16 满座

  expect(await getNextAvailableDates(branch.id, "2026-12-14", 2, { now: NOW })).toEqual(["2026-12-17", "2026-12-18", "2026-12-19"]);
  expect(await getNextAvailableDates(branch.id, "2026-12-14", 2, { now: NOW, limit: 1 })).toEqual(["2026-12-17"]);
  expect(await getNextAvailableDates(branch.id, "2026-12-14", 3, { now: NOW })).toEqual([]); // 没有够坐 3 人的桌
  expect(await getNextAvailableDates(branch.id, "2026-12-18", 2, { now: NOW })).toEqual(["2026-12-19"]); // 12-20 起超出提前天数
});

/** 改写前的实现（逐日调用 getBranchAvailability），当对照基准。 */
async function perDay(branchId: number, fromDate: string, partySize: number, opts: { limit?: number; scanDays?: number; now: Date }) {
  const { limit = 3, scanDays = 14, now } = opts;
  const dates = Array.from({ length: scanDays }, (_, i) => addDays(fromDate, i + 1));
  const results: Date[][] = [];
  for (const d of dates) results.push(await getBranchAvailability(branchId, d, partySize, now));
  return dates.filter((_, i) => results[i]!.length > 0).slice(0, limit);
}

/** 周一休息；周五周六 18:00 跨午夜到 02:00；其余午市 + 晚市。2 人桌、4 人桌各一张，清台缓冲 15 分钟。 */
async function busyBranch(tag: string) {
  const branch = await createBranch({ slug: `next-${tag}-${suffix}`, name: { en: "Next dates" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [
    ...[2, 3, 4, 7].flatMap((weekday) => [
      { weekday, opensAt: "12:00", closesAt: "14:00" },
      { weekday, opensAt: "18:00", closesAt: "20:00" },
    ]),
    { weekday: 5, opensAt: "18:00", closesAt: "02:00" },
    { weekday: 6, opensAt: "18:00", closesAt: "02:00" },
  ]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, durationMinutes: 90, turnoverMinutes: 15, minLeadMinutes: 0, maxDaysAhead: 20, maxParty: 8 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const small = await createTable(branch.id, { areaId: area.id, code: "T2", capacityMax: 2 });
  const big = await createTable(branch.id, { areaId: area.id, code: "T4", capacityMax: 4 });
  return { branchId: branch.id, tables: [small.id, big.id] };
}
const sg = (iso: string) => new Date(`${iso}+08:00`);

describe("固定条数查询的结果和逐日查一致", () => {
  test("休息日、特殊日期、跨午夜、占用、清台缓冲、超大人数、最远天数、提前量", async () => {
    const { branchId, tables } = await busyBranch("same");
    await replaceSpecialDates(
      branchId,
      [
        { date: "2026-12-16", periods: [], note: "" }, // 周三临时休息
        { date: "2026-12-21", periods: [{ opensAt: "10:00", closesAt: "11:30" }], note: "" }, // 周一本来休息，临时营业
        { date: "2026-12-24", periods: [{ opensAt: "22:00", closesAt: "03:00" }], note: "" }, // 临时改成跨午夜
      ],
      NOW,
    );
    const fill = async (start: string, end: string, which = tables) => {
      for (const tableId of which) await createBlock({ tableId, start: sg(start), end: sg(end), source: "walk_in" });
    };
    await fill("2026-12-15T11:00:00", "2026-12-15T21:00:00"); // 周二整天满
    await fill("2026-12-17T11:00:00", "2026-12-17T21:00:00", [tables[1]!]); // 周四只剩 2 人桌
    await fill("2026-12-18T17:00:00", "2026-12-19T02:00:00"); // 周五跨午夜整晚满
    await fill("2026-12-19T19:30:00", "2026-12-20T02:00:00"); // 周六只剩 18:00 这一格，且 19:30 正好等于用餐结束（缓冲挡掉）
    await fill("2026-12-20T13:30:00", "2026-12-20T14:00:00"); // 周日午市被缓冲挡掉
    await fill("2026-12-20T19:30:00", "2026-12-20T20:00:00");
    await fill("2026-12-25T00:00:00", "2026-12-25T03:00:00"); // 延续到次日凌晨的占用

    const nows = [NOW, sg("2026-12-14T23:30:00"), sg("2026-12-19T00:30:00"), sg("2026-12-19T17:45:00")];
    const froms = ["2026-12-01", "2026-12-13", "2026-12-14", "2026-12-18", "2026-12-23", "2026-12-30", "2027-03-01"];
    let found = 0;
    for (const lead of [0, 3 * 24 * 60]) {
      await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, durationMinutes: 90, turnoverMinutes: 15, minLeadMinutes: lead, maxDaysAhead: 20, maxParty: 8 });
      for (const now of nows)
        for (const from of froms)
          for (const party of [2, 4, 5, 9]) {
            const opts = { now, limit: 100 };
            const got = await getNextAvailableDates(branchId, from, party, opts);
            expect(got, `lead=${lead} now=${now.toISOString()} from=${from} party=${party}`).toEqual(await perDay(branchId, from, party, opts));
            found += got.length;
          }
    }
    expect(found).toBeGreaterThan(0); // 不是两边一起返回空
    expect(await getNextAvailableDates(branchId, "2026-12-14", 2, { now: NOW })).toEqual(await perDay(branchId, "2026-12-14", 2, { now: NOW }));

    await setBranchActive(branchId, false);
    expect(await getNextAvailableDates(branchId, "2026-12-14", 2, { now: NOW })).toEqual([]);
  }, 120_000);

  test("查询条数不随扫描天数增长；人数不合规则时不扫", async () => {
    const { branchId } = await busyBranch("count");
    const spy = vi.spyOn(pool, "query");
    const count = async (party: number, scanDays: number) => {
      spy.mockClear();
      await getNextAvailableDates(branchId, "2026-12-14", party, { now: NOW, scanDays });
      return spy.mock.calls.length;
    };
    try {
      const short = await count(2, 2);
      expect(short).toBeGreaterThan(0);
      expect(await count(2, 14)).toBe(short);
      expect(short).toBeLessThanOrEqual(6);
      expect(await count(9, 14)).toBeLessThanOrEqual(2); // 门店 + 规则
    } finally {
      spy.mockRestore();
    }
  });
});
