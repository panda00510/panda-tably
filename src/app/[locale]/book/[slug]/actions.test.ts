import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getBranchAvailability, updateBookingRules, DEFAULT_BOOKING_RULES } from "@/modules/reservation";
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { submitBookingAction } from "./actions";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.7" }) }));

const suffix = Math.random().toString(36).slice(2, 8);
const slug = `book-action-${suffix}`;
let branchId = 0;
let slot = "";
const key = (n: string) => `test-${suffix}-${n}`;
const input = (over: Record<string, unknown> = {}) => ({
  slug,
  startAt: slot,
  partySize: 2,
  guestName: "Test Guest",
  phone: "9123 4567",
  locale: "zh",
  idempotencyKey: key("a"),
  ...over,
});

beforeAll(async () => {
  const branch = await createBranch({ slug, name: { en: "Book action" } });
  branchId = branch.id;
  // 每天 11:00–23:00，一张 2 人桌，提前量 0、最多提前 60 天：取最后一天的第一个起点，避免「已过去」。
  await replaceWeeklyHours(branchId, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "11:00", closesAt: "23:00" })));
  await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, minLeadMinutes: 0, maxDaysAhead: 60 });
  const area = await createArea(branchId, { name: { en: "Hall" } });
  await createTable(branchId, { areaId: area.id, code: "T1", capacityMax: 2 });
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  slot = (await getBranchAvailability(branchId, day, 2))[0]!.toISOString();
});

afterAll(async () => {
  await db.delete(notificationOutbox).where(inArray(notificationOutbox.recipient, ["+6591234567", "+6598765432"]));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
  if (tables.length)
    await db.delete(tableBlocks).where(
      inArray(
        tableBlocks.tableId,
        tables.map((t) => t.id),
      ),
    );
  await db.delete(reservations).where(eq(reservations.branchId, branchId));
  await db.delete(branches).where(eq(branches.id, branchId));
  await pool.end();
});

describe("submitBookingAction", () => {
  test("books without any login, returns plain serialisable data, and a retry with the same key replays the same booking", async () => {
    const first = await submitBookingAction(input());
    expect(first).toMatchObject({ ok: true, code: expect.stringMatching(/^[0-9a-f]{24}$/), reservation: { startAt: slot, partySize: 2, guestName: "Test Guest", note: null } });
    expect(JSON.stringify(first)).not.toContain("6591234567"); // 公开确认页的数据里不带手机号（D19）
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
    const retry = await submitBookingAction(input());
    expect(retry).toEqual(first);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
  });

  test("the same slot for someone else is slot_taken with ISO alternatives; the same key with other contents is a conflict", async () => {
    const taken = await submitBookingAction(input({ idempotencyKey: key("b"), phone: "+65 9876 5432", guestName: "Other" }));
    expect(taken).toMatchObject({ ok: false, reason: "slot_taken" });
    if (!taken.ok && taken.reason === "slot_taken") {
      expect(taken.alternatives.length).toBeGreaterThan(0);
      for (const a of taken.alternatives) expect(new Date(a).toISOString()).toBe(a);
    }
    expect(await submitBookingAction(input({ phone: "+65 9876 5432" }))).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  test("untrusted input: bad phone / name point at the field; unknown branch and junk payloads never throw", async () => {
    expect(await submitBookingAction(input({ idempotencyKey: key("c"), phone: "123" }))).toEqual({ ok: false, reason: "invalid", field: "phone" });
    expect(await submitBookingAction(input({ idempotencyKey: key("d"), guestName: "   " }))).toEqual({ ok: false, reason: "invalid", field: "name" });
    expect(await submitBookingAction(input({ slug: "no-such-branch" }))).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await submitBookingAction(input({ idempotencyKey: key("e"), note: "x".repeat(201) }))).toEqual({ ok: false, reason: "invalid", field: "note" });
    expect(await submitBookingAction({ slug: 1 } as never)).toEqual({ ok: false, reason: "invalid", field: null });
  });
});
