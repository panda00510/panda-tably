import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, listBlocks } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { changeReservationTime, getBranchAvailability, RESERVATION_LIMITS, updateBookingRules, DEFAULT_BOOKING_RULES } from "@/modules/reservation";
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { GET, POST } from "./route";

// 占用查询照常走真的实现；有一个用例要在它前面插进「同键的上一次请求刚好提交了」。
vi.mock("@/modules/branch-tables", async (original) => {
  const real = await original<typeof import("@/modules/branch-tables")>();
  return { ...real, listBlocks: vi.fn(real.listBlocks) };
});

const suffix = Math.random().toString(36).slice(2, 8);
const slug = `book-api-${suffix}`;
const PHONES = ["+6591234567", "+6598765432", "+6587654321", "+6587654322", "+6587654323"];
let branchId = 0;
let otherSlug = "";
let slots: string[] = [];
const key = (n: string) => `test-${suffix}-${n}`;
const input = (over: Record<string, unknown> = {}) => ({
  startAt: slots[0],
  partySize: 2,
  guestName: "Test Guest",
  phone: "9123 4567",
  locale: "zh",
  idempotencyKey: key("a"),
  ...over,
});

const at = (s: string) => ({ params: Promise.resolve({ slug: s }) }) as never;
const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/book/x/reservations", {
    method: "POST",
    headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost", "x-forwarded-for": "198.51.100.7", ...headers },
    body: JSON.stringify(body),
  });
const book = async (body: unknown, s = slug, headers: Record<string, string> = {}) => (await POST(request(body, headers), at(s))).json();
const find = (s: string, k: string, ip = "198.51.100.8") =>
  GET(new Request(`http://localhost/api/book/${s}/reservations?key=${encodeURIComponent(k)}`, { headers: { "x-forwarded-for": ip } }), at(s));
const rows = () => db.select().from(reservations).where(eq(reservations.branchId, branchId));

beforeAll(async () => {
  const branch = await createBranch({ slug, name: { en: "Book API" } });
  branchId = branch.id;
  otherSlug = (await createBranch({ slug: `${slug}-other`, name: { en: "Other" } })).slug;
  // 每天 11:00–23:00，一张 2 人桌，提前量 0、最多提前 60 天：取第 40 天，避免「已过去」。
  await replaceWeeklyHours(branchId, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "11:00", closesAt: "23:00" })));
  await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, minLeadMinutes: 0, maxDaysAhead: 60 });
  const area = await createArea(branchId, { name: { en: "Hall" } });
  await createTable(branchId, { areaId: area.id, code: "T1", capacityMax: 2 });
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  slots = (await getBranchAvailability(branchId, day, 2)).map((s) => s.toISOString());
});

afterAll(async () => {
  await db.delete(notificationOutbox).where(inArray(notificationOutbox.recipient, PHONES));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(tableBlocks).where(
    inArray(
      tableBlocks.tableId,
      tables.map((t) => t.id),
    ),
  );
  await db.delete(reservations).where(eq(reservations.branchId, branchId));
  await db.delete(branches).where(inArray(branches.slug, [slug, `${slug}-other`]));
  await pool.end();
});

describe("POST /api/book/[slug]/reservations", () => {
  test("books without any login, returns plain data without the phone, and a lost reply + retry with the same key is still one booking", async () => {
    const first = await book(input());
    expect(first).toMatchObject({ ok: true, code: expect.stringMatching(/^[0-9a-f]{24}$/), reservation: { startAt: slots[0], partySize: 2, guestName: "Test Guest", note: null } });
    expect(JSON.stringify(first)).not.toContain("6591234567"); // 公开确认页的数据里不带手机号（D19）
    // 回应丢了、超时后重试、连点：同一个键，同一条预订。
    expect(await book(input())).toEqual(first);
    expect(await Promise.all([book(input()), book(input())])).toEqual([first, first]);
    expect(await rows()).toHaveLength(1);
  });

  test("two copies of a new request in flight at once still make one booking", async () => {
    const body = input({ startAt: slots[6], phone: "8765 4321", idempotencyKey: key("twin") });
    const [a, b] = await Promise.all([book(body), book(body)]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toEqual(a);
    expect((await rows()).filter((r) => r.idempotencyKey === key("twin"))).toHaveLength(1);
  });

  test("a retry whose first attempt commits while it is reading the free tables is told it is booked, not that the time was taken", async () => {
    const body = input({ startAt: slots[12], phone: "8765 4322", idempotencyKey: key("late") });
    const real = vi.mocked(listBlocks).getMockImplementation()!;
    let first: unknown;
    vi.mocked(listBlocks).mockImplementationOnce(async (...args) => {
      first = await book(body);
      return real(...args);
    });
    const retry = await book(body);
    expect(first).toMatchObject({ ok: true });
    expect(retry).toEqual(first);
    expect((await rows()).filter((r) => r.idempotencyKey === key("late"))).toHaveLength(1);
  });

  test("the same slot for someone else is slot_taken with ISO alternatives; the same key with other contents is a conflict", async () => {
    const taken = await book(input({ idempotencyKey: key("b"), phone: "+65 9876 5432", guestName: "Other" }));
    expect(taken).toMatchObject({ ok: false, reason: "slot_taken" });
    expect(taken.alternatives.length).toBeGreaterThan(0);
    for (const a of taken.alternatives) expect(new Date(a).toISOString()).toBe(a);
    expect(await book(input({ phone: "+65 9876 5432" }))).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  test("outside opening hours, unknown branch, and untrusted input: reasons, never a throw", async () => {
    const closed = `${slots[0]!.slice(0, 10)}T03:00:00+08:00`;
    expect(await book(input({ idempotencyKey: key("h"), startAt: closed }))).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await book(input({ idempotencyKey: key("c"), phone: "123" }))).toEqual({ ok: false, reason: "invalid", field: "phone" });
    expect(await book(input({ idempotencyKey: key("d"), guestName: "   " }))).toEqual({ ok: false, reason: "invalid", field: "name" });
    expect(await book(input(), "no-such-branch")).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await book(input({ idempotencyKey: key("e"), note: "x".repeat(201) }))).toEqual({ ok: false, reason: "invalid", field: "note" });
    for (const junk of [null, "x", [], { partySize: 2 }]) expect(await book(junk)).toEqual({ ok: false, reason: "invalid", field: null });
    // 地址里的门店说了算，请求体里的 slug 改不了它。
    expect(await book(input({ slug, idempotencyKey: key("f") }), "no-such-branch")).toEqual({ ok: false, reason: "slot_unavailable" });
  });

  test("a cross-site POST is refused before anything is written", async () => {
    const before = (await rows()).length;
    const res = await POST(request(input({ startAt: slots[18], idempotencyKey: key("x") }), { origin: "http://evil.example" }), at(slug));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await rows()).toHaveLength(before);
  });

  test("a retry after staff rescheduled the booking returns idempotency_conflict, and GET ?key= still resolves the booking code", async () => {
    const k = key("edited-after-lost");
    const body = input({ startAt: slots[15], phone: "+6587654321", idempotencyKey: k });
    const first = await book(body);
    expect(first).toMatchObject({ ok: true });
    const [made] = await db.select().from(reservations).where(and(eq(reservations.branchId, branchId), eq(reservations.idempotencyKey, k)));
    const moved = await changeReservationTime(branchId, made!.id, new Date(slots[17]!));
    expect(moved.ok).toBe(true);
    // 原样重发：时间已变，服务端拒重放，但按原键回查仍找得到这条预订。
    expect(await book(body)).toEqual({ ok: false, reason: "idempotency_conflict" });
    const hit = await find(slug, k);
    expect(hit.status).toBe(200);
    expect(await hit.json()).toEqual({ code: made!.publicCode });
  });

  test("attempts from one IP are rate limited; a replay of a made booking still answers", async () => {
    const ip = { "x-forwarded-for": "203.0.113.20" };
    let last: unknown;
    for (let i = 0; i <= RESERVATION_LIMITS.ipAttempts; i++) {
      last = await book(input({ idempotencyKey: key(`r${i}`), phone: "8765 4323", startAt: `${slots[0]!.slice(0, 10)}T03:00:00+08:00` }), slug, ip);
    }
    expect(last).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSeconds: expect.any(Number) });
    expect(await book(input(), slug, ip)).toMatchObject({ ok: true });
  });
});

describe("GET /api/book/[slug]/reservations?key=", () => {
  test("answers with the code only for a key booked at this branch", async () => {
    const [made] = await db.select().from(reservations).where(and(eq(reservations.branchId, branchId), eq(reservations.idempotencyKey, key("a"))));
    const hit = await find(slug, key("a"));
    expect(hit.headers.get("cache-control")).toBe("no-store");
    expect(await hit.json()).toEqual({ code: made!.publicCode });
    expect((await find(slug, key("never-sent"))).status).toBe(404);
    expect((await find(otherSlug, key("a"))).status).toBe(404);
    expect((await find("no-such-branch", key("a"))).status).toBe(404);
    for (const bad of ["", "short", "a b c d e f", "nul\0nul\0nul"]) expect((await find(slug, bad)).status).toBe(404);
  });

  test("rate limited per IP", async () => {
    let last = 0;
    for (let i = 0; i <= 60; i++) last = (await find(slug, key("a"), "203.0.113.21")).status;
    expect(last).toBe(429);
  });
});
