import { eq, inArray } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createBlock, createTable, releaseBlock, setTableActive } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceSpecialDates, replaceWeeklyHours, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { DEFAULT_BOOKING_RULES, RULE_FIELDS, RULE_LIMITS, type RuleField } from "./rules";
import { reservationRules } from "./schema";
import { findBookableSlot, getBookingRules, getBranchAvailability, updateBookingRules } from "./service";

// 测试库在各测试文件间共享：slug 加随机后缀，只清理自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

afterAll(async () => {
  if (branchIds.length) {
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length)
      await db.delete(tableBlocks).where(
        inArray(
          tableBlocks.tableId,
          tables.map((t) => t.id),
        ),
      );
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id)); // 区域、桌台、规则、特殊日期随门店级联删除
  }
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const FRIDAY_EVENING = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const hhmm = (ds: Date[]) =>
  ds.map((d) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Singapore", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d));
const day = (date: string, periods: { opensAt: string; closesAt: string }[] = []) => ({ date, periods, note: "" });

/** 新门店：周五 18:00–22:00，用餐 60 分钟、无缓冲、无最短提前量；一张 2 人桌（small）、一张 4 人桌（big）。 */
async function setup() {
  const branch = await createBranch({ slug: `resv-${suffix}-${branchIds.length}`, name: { en: "Reservation test" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [FRIDAY_EVENING]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const small = await createTable(branch.id, { areaId: area.id, code: "S1", capacityMax: 2 });
  const big = await createTable(branch.id, { areaId: area.id, code: "B1", capacityMax: 4 });
  return { branchId: branch.id, small, big };
}

const at = (iso: string) => new Date(iso);
const block = (tableId: number, start: string, end: string) => createBlock({ tableId, start: at(start), end: at(end), source: "walk_in" });

describe("booking rules", () => {
  test("a branch with no saved rules gets the documented defaults", async () => {
    const branch = await createBranch({ slug: `rules-${suffix}`, name: { en: "Rules" } });
    branchIds.push(branch.id);
    expect(await getBookingRules(branch.id)).toEqual(DEFAULT_BOOKING_RULES);
    expect(DEFAULT_BOOKING_RULES).toEqual({
      slotMinutes: 30,
      durationMinutes: 90,
      minLeadMinutes: 60,
      maxDaysAhead: 30,
      minParty: 1,
      maxParty: 10,
      turnoverMinutes: 10, // D1：清台缓冲默认 10 分钟
    });
  });

  test("saving is an upsert: a second save replaces the first, one row per branch", async () => {
    const { branchId } = await setup();
    const next = { ...DEFAULT_BOOKING_RULES, slotMinutes: 15, maxParty: 8, turnoverMinutes: 10 };
    expect(await updateBookingRules(branchId, next)).toEqual(next);
    expect(await getBookingRules(branchId)).toEqual(next);
    expect(await db.select().from(reservationRules).where(eq(reservationRules.branchId, branchId))).toHaveLength(1);
  });

  test("bad input is rejected and the saved rules stay untouched", async () => {
    const { branchId } = await setup();
    const saved = await getBookingRules(branchId);
    const bad = [
      { ...saved, slotMinutes: 0 },
      { ...saved, durationMinutes: 1.5 },
      { ...saved, maxDaysAhead: -1 },
      { ...saved, minParty: 5, maxParty: 4 },
      { ...saved, turnoverMinutes: Number.NaN },
      { ...saved, minLeadMinutes: "60" },
      { ...saved, maxParty: undefined },
    ];
    for (const input of bad) await expect(updateBookingRules(branchId, input)).rejects.toBeInstanceOf(ZodError);
    expect(await getBookingRules(branchId)).toEqual(saved);
    await expect(updateBookingRules(999_999_999, DEFAULT_BOOKING_RULES)).rejects.toThrow(/not found/);
  });

  test("database check constraints use the same limits as the zod schema", async () => {
    const { branchId } = await setup();
    const set = (f: RuleField, v: number) => db.update(reservationRules).set({ [f]: v }).where(eq(reservationRules.branchId, branchId));
    for (const f of RULE_FIELDS) {
      const { min, max } = RULE_LIMITS[f];
      await expect(set(f, min - 1), `${f} below min`).rejects.toThrow();
      await expect(set(f, max + 1), `${f} above max`).rejects.toThrow();
      await expect(set(f, min), `${f} at min`).resolves.toBeDefined();
      if (f !== "minParty") await expect(set(f, max), `${f} at max`).resolves.toBeDefined(); // minParty 取最大值会超过 maxParty
    }
    await expect(db.update(reservationRules).set({ minParty: 6, maxParty: 5 }).where(eq(reservationRules.branchId, branchId))).rejects.toThrow();
  });
});

describe("getBranchAvailability", () => {
  test("open evening, free tables: every step until closing minus the dining time", async () => {
    const { branchId } = await setup();
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, NOW))).toEqual([
      "18:00", "18:30", "19:00", "19:30", "20:00", "20:30", "21:00",
    ]);
    // 周六没有营业时段
    expect(await getBranchAvailability(branchId, "2026-12-19", 2, NOW)).toEqual([]);
  });

  test("party size: only tables that seat them count, and the saved min/max party apply", async () => {
    const { branchId, big } = await setup();
    expect(await getBranchAvailability(branchId, "2026-12-18", 4, NOW)).toHaveLength(7); // 只有 4 人桌坐得下，但它空着
    expect(await getBranchAvailability(branchId, "2026-12-18", 5, NOW)).toEqual([]); // 没有够坐的桌
    await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, minParty: 2, maxParty: 4 });
    expect(await getBranchAvailability(branchId, "2026-12-18", 1, NOW)).toEqual([]); // 低于最少人数
    expect(await getBranchAvailability(branchId, "2026-12-18", 5, NOW)).toEqual([]); // 高于最多人数
    // 归档 4 人桌后，4 人没桌可坐
    await setTableActive(branchId, big.id, false);
    expect(await getBranchAvailability(branchId, "2026-12-18", 4, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toHaveLength(7);
  });

  test("existing blocks take tables out of the slots they overlap; the other table keeps the slot open", async () => {
    const { branchId, small, big } = await setup();
    await block(small.id, "2026-12-18T18:00:00+08:00", "2026-12-18T19:00:00+08:00");
    // 4 人桌还空着：2 人照样都能订。
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toHaveLength(7);
    await block(big.id, "2026-12-18T18:00:00+08:00", "2026-12-18T19:00:00+08:00");
    // 两张桌 18:00–19:00 都占了：18:00、18:30 起的 60 分钟会压到，19:00 起恰好首尾相接，可订。
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, NOW))).toEqual(["19:00", "19:30", "20:00", "20:30", "21:00"]);
  });

  test("a released block frees its slot again", async () => {
    const { branchId, small, big } = await setup();
    const a = await block(small.id, "2026-12-18T18:00:00+08:00", "2026-12-18T19:00:00+08:00");
    await block(big.id, "2026-12-18T18:00:00+08:00", "2026-12-18T19:00:00+08:00");
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toHaveLength(5);
    await releaseBlock(a.id);
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toHaveLength(7);
  });

  test("minimum notice is measured from now", async () => {
    const { branchId } = await setup();
    await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 60 });
    // 周五 18:30 现在，要提前 60 分钟 → 最早 19:30。
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, at("2026-12-18T18:30:00+08:00")))).toEqual(["19:30", "20:00", "20:30", "21:00"]);
  });

  test("turnover buffer keeps the table held after dining ends", async () => {
    const { branchId, small, big } = await setup();
    await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, durationMinutes: 60, minLeadMinutes: 0, turnoverMinutes: 30 });
    await block(small.id, "2026-12-18T19:30:00+08:00", "2026-12-18T20:30:00+08:00");
    await block(big.id, "2026-12-18T19:30:00+08:00", "2026-12-18T20:30:00+08:00");
    // 18:00 起占到 19:30（60 + 30 缓冲）刚好不压；18:30 起占到 20:00，压到 19:30 的预订。
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, NOW))).toEqual(["18:00", "20:30", "21:00"]);
  });

  test("a special-date closure empties that day only", async () => {
    const { branchId } = await setup();
    await replaceSpecialDates(branchId, [day("2026-12-18")], NOW);
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "2026-12-25", 2, NOW)).toHaveLength(7);
  });

  test("a special-date replacement period replaces the weekly hours", async () => {
    const { branchId } = await setup();
    await replaceSpecialDates(branchId, [day("2026-12-18", [{ opensAt: "12:00", closesAt: "14:00" }])], NOW);
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, NOW))).toEqual(["12:00", "12:30", "13:00"]);
    // 平时不开的周六也可以临时开
    await replaceSpecialDates(branchId, [day("2026-12-19", [{ opensAt: "10:00", closesAt: "11:00" }])], NOW);
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-19", 2, NOW))).toEqual(["10:00"]);
  });

  test("blocks carried over from the previous night still block the early hours", async () => {
    const { branchId, small, big } = await setup();
    // 周六凌晨 00:00–03:00 临时营业（活动夜）；周五 23:30 开的两张 walk-in 占用到周六 01:00。
    await replaceSpecialDates(branchId, [day("2026-12-19", [{ opensAt: "00:00", closesAt: "03:00" }])], NOW);
    await block(small.id, "2026-12-18T23:30:00+08:00", "2026-12-19T01:00:00+08:00");
    await block(big.id, "2026-12-18T23:30:00+08:00", "2026-12-19T01:00:00+08:00");
    // 00:00、00:30 起的 60 分钟压到延续过来的占用；01:00 首尾相接可订。不查前一晚的占用就会多出 00:00 和 00:30。
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-19", 2, NOW))).toEqual(["01:00", "01:30", "02:00"]);
  });

  test("an overnight period is anchored to its start date and blocks after midnight count", async () => {
    const { branchId, small, big } = await setup();
    await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "22:00", closesAt: "02:00" }]);
    // 周六 00:30–01:30 两桌都被占。
    await block(small.id, "2026-12-19T00:30:00+08:00", "2026-12-19T01:30:00+08:00");
    await block(big.id, "2026-12-19T00:30:00+08:00", "2026-12-19T01:30:00+08:00");
    // 00:00、00:30、01:00 起的 60 分钟都压到占用；23:30–00:30 与占用首尾相接，可订。
    expect(hhmm(await getBranchAvailability(branchId, "2026-12-18", 2, NOW))).toEqual(["22:00", "22:30", "23:00", "23:30"]);
    expect(await getBranchAvailability(branchId, "2026-12-19", 2, NOW)).toEqual([]); // 周六不另开
  });

  // 夏令时切换日只有 23 小时：「前一个营业日」要按日历减一天，不能减 24 小时。
  test.each([
    ["America/New_York", "2027-03-14", "2027-03-15T00:30:00-04:00", "2027-03-14T19:00:00-04:00"],
    ["Europe/London", "2027-03-28", "2027-03-29T00:30:00+01:00", "2027-03-28T19:00:00+01:00"],
  ])("%s: a listed 00:30 slot of the DST switch day is accepted", async (timezone, sunday, startAt, now) => {
    const { branchId } = await setup();
    await db.update(branches).set({ timezone }).where(eq(branches.id, branchId));
    await replaceWeeklyHours(branchId, [{ weekday: 7, opensAt: "18:00", closesAt: "02:00" }]);
    expect(await getBranchAvailability(branchId, sunday, 2, at(now))).toContainEqual(at(startAt));
    expect(await findBookableSlot(branchId, timezone, at(startAt), 2, at(now))).toMatchObject({ date: sunday });
  });

  test("closed, missing or malformed requests give an empty list, never an error", async () => {
    const { branchId } = await setup();
    expect(await getBranchAvailability(999_999_999, "2026-12-18", 2, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "tomorrow", 2, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "2026-02-30", 2, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "2026-12-18", Number.NaN, NOW)).toEqual([]);
    expect(await getBranchAvailability(branchId, "2026-12-13", 2, NOW)).toEqual([]); // 昨天
    expect(await getBranchAvailability(branchId, "2027-12-18", 2, NOW)).toEqual([]); // 超出可订天数
    await setBranchActive(branchId, false);
    expect(await getBranchAvailability(branchId, "2026-12-18", 2, NOW)).toEqual([]); // 停业门店不可订
  });
});
