import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { windowFor } from "@/lib/stats-window";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { reservations, type ReservationStatus } from "./schema";
import { getBookingStatsByBranchDay } from "./stats";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let n = 0;

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await pool.end();
});

async function newBranch(timezone: string) {
  const [b] = await db.insert(branches).values({ slug: `rst-${suffix}-${branchIds.length}`, name: { en: "Stats test" }, timezone }).returning();
  branchIds.push(b!.id);
  return b!.id;
}

/** 直接写预订行：统计只读它，不需要桌台和占用。 */
const book = (branchId: number, startAt: string, status: ReservationStatus, partySize: number) =>
  db.insert(reservations).values({
    branchId,
    guestName: "Stats Guest",
    phone: "+6580000000",
    partySize,
    startAt: new Date(startAt),
    endAt: new Date(new Date(startAt).getTime() + 5_400_000),
    status,
    locale: "en",
    idempotencyKey: `rst-${suffix}-${n++}`,
  });

let sg = 0;
let tokyo = 0;
const NOW = new Date("2026-12-17T08:00:00Z");

beforeAll(async () => {
  sg = await newBranch("Asia/Singapore");
  tokyo = await newBranch("Asia/Tokyo");
  await book(sg, "2026-12-16T15:59:59Z", "completed", 2); // 新加坡 12-16（范围外）
  await book(sg, "2026-12-16T16:00:00Z", "completed", 4); // 12-17 00:00（含）
  await book(sg, "2026-12-17T04:00:00Z", "seated", 2);
  await book(sg, "2026-12-17T05:00:00Z", "no_show", 3);
  await book(sg, "2026-12-17T06:00:00Z", "no_show", 2);
  await book(sg, "2026-12-17T07:00:00Z", "cancelled", 6);
  await book(sg, "2026-12-17T07:30:00Z", "confirmed", 2); // 比 NOW(08:00Z) 早，还是已确认 = 逾期未处理
  await book(sg, "2026-12-17T11:00:00Z", "confirmed", 5); // 还没到
  await book(sg, "2026-12-17T16:00:00Z", "completed", 2); // 12-18（不含）
  await book(tokyo, "2026-12-16T15:30:00Z", "no_show", 2); // 东京 12-17 00:30
});

describe("getBookingStatsByBranchDay", () => {
  test("counts statuses and covers per branch and local day; cancelled bookings add no covers", async () => {
    const rows = await getBookingStatsByBranchDay([windowFor(sg, "Asia/Singapore", "2026-12-17", "2026-12-17"), windowFor(tokyo, "Asia/Tokyo", "2026-12-17", "2026-12-17")], NOW);
    expect(rows).toEqual([
      { branchId: sg, day: "2026-12-17", bookings: 7, arrivals: 2, noShows: 2, cancelled: 1, bookedCovers: 4 + 2 + 3 + 2 + 2 + 5, arrivedCovers: 6, overdue: 1 },
      { branchId: tokyo, day: "2026-12-17", bookings: 1, arrivals: 0, noShows: 1, cancelled: 0, bookedCovers: 2, arrivedCovers: 0, overdue: 0 },
    ]);
  });

  test("the day edges: 15:59:59Z belongs to the previous Singapore day, 16:00:00Z to the next", async () => {
    const rows = await getBookingStatsByBranchDay([windowFor(sg, "Asia/Singapore", "2026-12-16", "2026-12-18")], NOW);
    expect(rows.map((r) => [r.day, r.bookings])).toEqual([
      ["2026-12-16", 1],
      ["2026-12-17", 7],
      ["2026-12-18", 1],
    ]);
    expect(await getBookingStatsByBranchDay([], NOW)).toEqual([]);
  });
});
