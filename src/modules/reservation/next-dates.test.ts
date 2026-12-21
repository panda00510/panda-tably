import { eq, inArray } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createBlock, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceSpecialDates, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { DEFAULT_BOOKING_RULES } from "./rules";
import { getNextAvailableDates } from "./next-dates";
import { updateBookingRules } from "./service";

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
