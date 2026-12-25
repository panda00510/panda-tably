import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation, getBranchAvailability, updateBookingRules, DEFAULT_BOOKING_RULES } from "@/modules/reservation";
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { POST as cancel } from "./cancel/route";
import { POST as time } from "./time/route";

const suffix = Math.random().toString(36).slice(2, 8);
const phone = `+6586${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
let branchId = 0;
let code = "";
let slots: string[] = [];

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", {
    method: "POST",
    headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost", "x-forwarded-for": "198.51.100.9", ...headers },
    body: JSON.stringify(body),
  });
const at = (c = code) => ({ params: Promise.resolve({ code: c }) }) as never;
const run = async (route: typeof cancel | typeof time, body: unknown = {}, c = code) => (await route(post(body), at(c))).json();
const sent = async (template: string) =>
  (await db.select().from(notificationOutbox).where(eq(notificationOutbox.recipient, phone))).filter((m) => m.template === template).length;

beforeAll(async () => {
  branchId = (await createBranch({ slug: `manage-api-${suffix}`, name: { en: "Manage API" } })).id;
  await replaceWeeklyHours(branchId, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "11:00", closesAt: "23:00" })));
  await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, minLeadMinutes: 0, maxDaysAhead: 60 });
  const area = await createArea(branchId, { name: { en: "Hall" } });
  await createTable(branchId, { areaId: area.id, code: "T1", capacityMax: 2 });
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  slots = (await getBranchAvailability(branchId, day, 2)).map((s) => s.toISOString());
  const made = await createReservation({ branchId, startAt: slots[0], partySize: 2, guestName: "G", phone, locale: "en", idempotencyKey: `manage-${suffix}` });
  if (!made.ok) throw new Error(made.reason);
  code = made.reservation.publicCode;
});

afterAll(async () => {
  await db.delete(notificationOutbox).where(like(notificationOutbox.recipient, phone));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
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

describe("guest change / cancel over HTTP", () => {
  test("bad code and bad time are answered as reasons; a cross-site POST is refused", async () => {
    expect(await run(cancel, {}, "nope")).toEqual({ ok: false, reason: "not_found" });
    expect(await run(time, { startAt: slots[2] }, "0".repeat(24))).toEqual({ ok: false, reason: "not_found" });
    expect(await run(time, { startAt: "soon" })).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await run(time, null)).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await run(time, { startAt: `${slots[0]!.slice(0, 10)}T03:00:00+08:00` })).toEqual({ ok: false, reason: "slot_unavailable" });
    for (const route of [cancel, time]) expect((await route(post({ startAt: slots[2] }, { origin: "http://evil.example" }), at())).status).toBe(403);
    expect(await sent("reservation_rescheduled")).toBe(0);
  });

  test("moving: a retry or double tap succeeds without a second message or counting twice", async () => {
    const [a, b] = await Promise.all([run(time, { startAt: slots[4] }), run(time, { startAt: slots[4] })]);
    expect([a.changed, b.changed].sort()).toEqual([false, true]);
    expect(await run(time, { startAt: slots[4] })).toEqual({ ok: true, changed: false });
    expect(await sent("reservation_rescheduled")).toBe(1);
    const [row] = await db.select().from(reservations).where(eq(reservations.publicCode, code));
    expect(row!.guestChanges).toBe(1);
  });

  test("cancelling: a retry or double tap succeeds without a second message", async () => {
    const [a, b] = await Promise.all([run(cancel), run(cancel)]);
    expect([a.changed, b.changed].sort()).toEqual([false, true]);
    expect(await run(cancel)).toEqual({ ok: true, changed: false });
    expect(await sent("reservation_cancelled")).toBe(1);
  });

  test("rate limited per IP", async () => {
    let last: unknown;
    for (let i = 0; i <= 60; i++) last = await (await cancel(post({}, { "x-forwarded-for": "203.0.113.30" }), at("0".repeat(24)))).json();
    expect(last).toEqual({ ok: false, reason: "rate_limited" });
  });
});
