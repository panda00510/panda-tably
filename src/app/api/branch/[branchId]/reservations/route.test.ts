import { eq, inArray, like, or } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { addDays } from "@/lib/time";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { members } from "@/modules/members/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation, type ReservationBoardData } from "@/modules/reservation";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 订座管理的轮询接口：登录态用假的，门店范围判断和数据走真的。
const who = vi.hoisted(() => ({ staff: null as null | { role: "branch_staff"; branchId: number } }));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  getCurrentStaff: vi.fn(async () => who.staff),
}));
const { GET } = await import("./route");

const suffix = Math.random().toString(36).slice(2, 8);
const phone = `+65${80_000_000 + Math.floor(Math.random() * 9_000_000)}`;
const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一
const DAY = "2026-12-18"; // 周五
let branchId = 0;

beforeAll(async () => {
  const branch = await createBranch({ slug: `resv-route-${suffix}`, name: { en: "Reservations route" } });
  branchId = branch.id;
  await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "22:00" }]);
  const area = await createArea(branchId, { name: { en: "Hall" } });
  await createTable(branchId, { areaId: area.id, code: "R1", capacityMax: 4 });
  const booked = await createReservation(
    { branchId, startAt: new Date(`${DAY}T19:00:00+08:00`), partySize: 2, guestName: "Route Guest", phone, locale: "en", idempotencyKey: `resv-route-${suffix}` },
    { now: NOW },
  );
  if (!booked.ok) throw new Error(booked.reason);
});
afterAll(async () => {
  const resv = await db.select({ id: reservations.id }).from(reservations).where(eq(reservations.branchId, branchId));
  if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
  await db.delete(reservations).where(eq(reservations.branchId, branchId));
  await db.delete(members).where(eq(members.phone, phone));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
  await db.delete(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(branches).where(eq(branches.id, branchId));
  await pool.end();
});
beforeEach(() => {
  who.staff = { role: "branch_staff", branchId };
});

const call = (id: number | string, qs = "") =>
  GET(new Request(`http://test/api/branch/${id}/reservations${qs}`), { params: Promise.resolve({ branchId: String(id) }) } as never);

describe("GET /api/branch/[branchId]/reservations", () => {
  test("401 without a sign-in; 403 for another branch or a bad id; no-store", async () => {
    who.staff = null;
    const anon = await call(branchId);
    expect(anon.status).toBe(401);
    expect(anon.headers.get("cache-control")).toBe("no-store");
    who.staff = { role: "branch_staff", branchId: branchId + 1 };
    const other = await call(branchId);
    expect(other.status).toBe(403);
    expect(other.headers.get("cache-control")).toBe("no-store");
    who.staff = { role: "branch_staff", branchId };
    expect((await call("abc")).status).toBe(403);
  });

  test("returns the day asked for, with the server's clock", async () => {
    const before = Date.now();
    const res = await call(branchId, `?date=${DAY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = (await res.json()) as ReservationBoardData;
    expect(data.date).toBe(DAY);
    expect(data.rows.map((r) => r.guestName)).toEqual(["Route Guest"]);
    expect(data.now).toBeGreaterThanOrEqual(before);
    expect(data.timeline.areas).toHaveLength(1);
    expect(data.waitlist.entries).toEqual([]);
    expect(data.today <= data.calendarToday && data.calendarToday <= addDays(data.today, 1)).toBe(true);
  });

  test("a missing or invalid date means today's business day", async () => {
    for (const qs of ["", "?date=2026-02-30", "?date=nope", "?date="]) {
      const data = (await (await call(branchId, qs)).json()) as ReservationBoardData;
      expect(data.date, qs).toBe(data.today);
    }
  });
});
