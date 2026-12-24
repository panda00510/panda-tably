import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { addDays, zonedParts } from "@/lib/time";
import { createBranch, getBranch, getWeeklyHours, listSpecialDates, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理用
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 直接插预订行
import { setBranchActiveAction } from "./hq/branches/actions";
import { saveHoursAction } from "./branch/[branchId]/settings/hours/actions";
import { saveSpecialDatesAction } from "./branch/[branchId]/settings/special-dates/actions";

// D40：有预订会扑空时先不保存；确认过数量才保存；确认后又多了就再问一次。权限在 access-matrix 里测。
vi.mock("@/modules/auth", () => ({ requireBranchAccess: async () => {}, requireRole: async () => {} }));
vi.mock("next/cache", async (original) => ({ ...(await original<object>()), refresh: () => {}, revalidatePath: () => {} }));

const suffix = Math.random().toString(36).slice(2, 8);
const date = addDays(zonedParts(new Date(), "Asia/Singapore").date, 10);
const everyDay = (closesAt: string) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "10:00", closesAt }));
const made: number[] = [];
let n = 0;

async function branchWithBooking() {
  const { id } = await createBranch({ slug: `hi-${suffix}-${made.length}`, name: { en: "Hours impact" } });
  made.push(id);
  await replaceWeeklyHours(id, everyDay("22:00"));
  await book(id);
  return id;
}

/** 那天 19:00–20:30 的一条预订。 */
async function book(branchId: number, status: "confirmed" | "cancelled" = "confirmed") {
  n += 1;
  await db.insert(reservations).values({
    branchId,
    guestName: `Guest ${n}`,
    phone: "+6581234567",
    partySize: 2,
    startAt: new Date(`${date}T19:00:00+08:00`),
    endAt: new Date(`${date}T20:30:00+08:00`),
    status,
    locale: "en",
    idempotencyKey: `hi-${suffix}-${n}`,
  });
}

const affected = (count: number) => ({ ok: false, error: "affected", affected: { count } });

afterAll(async () => {
  if (made.length) await db.delete(branches).where(inArray(branches.id, made)); // 预订、时段随门店级联删除
  await pool.end();
});

describe("改营业时间 / 特殊日期 / 停业前先确认受影响的预订", () => {
  test("每周营业时间：先不保存；确认后又多一条就再问；确认最新数量后保存", async () => {
    const id = await branchWithBooking();
    await book(id, "cancelled");

    const first = await saveHoursAction(id, everyDay("20:00"));
    expect(first).toMatchObject(affected(1));
    expect(first).toMatchObject({ affected: { branchId: id, items: [{ date, guestName: expect.stringContaining("Guest") }] } });
    expect((await getWeeklyHours(id))[0]!.closesAt).toBe("22:00");

    await book(id);
    expect(await saveHoursAction(id, everyDay("20:00"), 1)).toMatchObject(affected(2));
    expect((await getWeeklyHours(id))[0]!.closesAt).toBe("22:00");

    expect(await saveHoursAction(id, everyDay("20:00"), 2)).toEqual({ ok: true });
    expect((await getWeeklyHours(id))[0]!.closesAt).toBe("20:00");
    // 已经在营业时间外的不再打扰。
    expect(await saveHoursAction(id, everyDay("19:00"))).toEqual({ ok: true });
  });

  test("特殊日期：那天改休息要确认，不影响预订的改动直接保存", async () => {
    const id = await branchWithBooking();
    const closed = [{ date, periods: [], note: "" }];

    expect(await saveSpecialDatesAction(id, [{ date, periods: [{ opensAt: "10:00", closesAt: "21:00" }] }])).toEqual({ ok: true });
    expect(await saveSpecialDatesAction(id, closed)).toMatchObject(affected(1));
    expect((await listSpecialDates(id))[0]!.periods).toHaveLength(1);
    expect(await saveSpecialDatesAction(id, closed, 1)).toEqual({ ok: true });
    expect((await listSpecialDates(id))[0]!.periods).toEqual([]);
    expect(await saveSpecialDatesAction(id, [{ date: "nonsense", periods: [] }])).toEqual({ ok: false, error: "invalid" });
  });

  test("停业：全部未开始的都算，确认后才停；恢复营业不问", async () => {
    const id = await branchWithBooking();
    const isActive = async () => (await getBranch(id))!.isActive;

    expect(await setBranchActiveAction(id, false)).toMatchObject({ count: 1 });
    expect(await isActive()).toBe(true);

    for (let i = 0; i < 8; i++) await book(id);
    const again = await setBranchActiveAction(id, false, 1);
    expect(again).toMatchObject({ count: 9 });
    expect(again!.items).toHaveLength(8);
    expect(await isActive()).toBe(true);

    expect(await setBranchActiveAction(id, false, 9)).toBeNull();
    expect(await isActive()).toBe(false);
    expect(await setBranchActiveAction(id, true)).toBeNull();
    expect(await isActive()).toBe(true);
    await db.delete(reservations).where(eq(reservations.branchId, id));
  });
});
