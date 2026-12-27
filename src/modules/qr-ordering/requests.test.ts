import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { runFloorAction } from "./api";
import { getEndedVisit, guestAddLine, guestPoll, guestRequest, guestSubmit } from "./guest";
import { markLineServed, listKitchenTickets } from "./kitchen";
import { listGuestRequests, RequestNotFoundError, resolveRequest, setServiceRequest } from "./requests";
import { orderBatches, serviceRequests, tableSessions } from "./schema";
import { clearSession, closeSession, getFloor, moveSession, openTable } from "./service";

// 桌边请求（D31）和这一拨客人的会话凭据（M7.4）。

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let tea = 0;
let n = 0;
const key = () => `req-${suffix}-${n++}`;
/** 一次叫 / 撤的请求体，序号一路递增。 */
const ask = (kind: unknown, on: unknown) => ({ kind, on, clientId: `req-phone-${suffix}`, seq: ++n });

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Request test ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
});
afterAll(async () => {
  if (branchIds.length) {
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds)); // 请求随会话级联删除
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

async function setup() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `req-${suffix}-${branchIds.length}`, name: { en: "Request test" } })
    .returning();
  branchIds.push(b!.id);
  const area = await createArea(b!.id, { name: { en: "Hall" } });
  const table = await createTable(b!.id, { areaId: area.id, code: "R1", capacityMax: 4 });
  const session = await openTable(b!.id, { tableId: table.id });
  return { branchId: b!.id, table, session, token: table.qrToken };
}
const rowsOf = (sessionId: number) => db.select().from(serviceRequests).where(eq(serviceRequests.sessionId, sessionId));
const floorOf = async (branchId: number) => (await getFloor(branchId)).tables[0]!;

describe("service requests", () => {
  test("phones tapping the same request at once make one row; cancel and call again works", async () => {
    const { session, branchId } = await setup();
    await Promise.all(Array.from({ length: 6 }, () => setServiceRequest(session.id, "water", true)));
    expect(await rowsOf(session.id)).toHaveLength(1);
    expect(await listGuestRequests(session.id)).toEqual([{ kind: "water", status: "waiting" }]);
    expect((await floorOf(branchId)).requests).toMatchObject([{ kind: "water" }]);

    await setServiceRequest(session.id, "water", false);
    expect(await listGuestRequests(session.id)).toEqual([]);
    expect((await floorOf(branchId)).requests).toBeUndefined();
    await setServiceRequest(session.id, "water", true);
    expect(await rowsOf(session.id)).toHaveLength(2);
  });

  test("a retry with the same seq after staff marked it done does not call them again", async () => {
    const { session, branchId } = await setup();
    const mark = { clientId: `req-phone-${suffix}`, seq: 1 };
    await setServiceRequest(session.id, "water", true, mark);
    await resolveRequest(branchId, (await floorOf(branchId)).requests![0]!.id, null);
    await setServiceRequest(session.id, "water", true, mark);
    expect(await rowsOf(session.id)).toHaveLength(1);
    expect(await listGuestRequests(session.id)).toEqual([{ kind: "water", status: "done" }]);
  });

  test("only this branch's staff can mark it done; twice is harmless; the guest is told for a short while", async () => {
    const a = await setup();
    const b = await setup();
    await setServiceRequest(a.session.id, "help", true);
    const id = (await floorOf(a.branchId)).requests![0]!.id;
    await expect(resolveRequest(b.branchId, id, null)).rejects.toThrow(RequestNotFoundError);
    expect(await runFloorAction(b.branchId, () => resolveRequest(b.branchId, id, null))).toMatchObject({ ok: false, error: "notFound" });
    expect((await floorOf(a.branchId)).requests).toHaveLength(1);

    expect(await Promise.all([resolveRequest(a.branchId, id, null), resolveRequest(a.branchId, id, null)])).toEqual(expect.arrayContaining([true, false]));
    expect(await listGuestRequests(a.session.id)).toEqual([{ kind: "help", status: "done" }]);
    expect(await listGuestRequests(a.session.id, new Date(Date.now() + 3 * 60_000))).toEqual([]);
  });

  test("a bill request shows how many dishes are still cooking", async () => {
    const { branchId, token } = await setup();
    await guestAddLine(token, undefined, { itemId: tea, clientKey: key() });
    await guestAddLine(token, undefined, { itemId: tea, note: "no ice", clientKey: key() });
    await guestSubmit(token, undefined, { expectedVersion: 2, idempotencyKey: key() });
    expect(await guestRequest(token, undefined, ask("bill", true))).toMatchObject({ ok: true, requests: [{ kind: "bill", status: "waiting" }] });
    expect((await floorOf(branchId)).requests).toMatchObject([{ kind: "bill", unserved: 2 }]);
    const [ticket] = (await listKitchenTickets(branchId)).open;
    expect(ticket!.lines.map((l) => l.note)).toEqual([null, "no ice"]);
    await markLineServed(branchId, ticket!.lines[0]!.id);
    expect((await floorOf(branchId)).requests).toMatchObject([{ unserved: 1 }]);
  });

  test("a request racing the table being closed never stays open", async () => {
    for (let i = 0; i < 5; i++) {
      const { branchId, session, token } = await setup();
      const [asked] = await Promise.all([guestRequest(token, undefined, ask("water", true)), closeSession(branchId, session.id)]);
      expect((await rowsOf(session.id)).filter((r) => r.resolvedAt === null)).toEqual([]);
      if (!asked.ok) expect(asked.reason).toBe("closed");
    }
  });

  test("bad input, a closed session and a flood are refused", async () => {
    const { branchId, session, token } = await setup();
    expect(await guestRequest(token, undefined, ask("dance", true))).toEqual({ ok: false, reason: "invalid" });
    expect(await guestRequest(token, undefined, ask("water", "yes"))).toEqual({ ok: false, reason: "invalid" });
    const results = [];
    for (let i = 0; i < 12; i++) results.push(await guestRequest(token, undefined, ask("water", i % 2 === 0)));
    expect(results.at(-1)).toMatchObject({ ok: false, reason: "rate_limited" });
    await closeSession(branchId, session.id);
    await expect(setServiceRequest(session.id, "water", true)).rejects.toThrow("not open");
  });
});

describe("notes and the session a page belongs to", () => {
  test("notes are trimmed to one line, spaces only mean none, 100 characters at most; emoji and markup are just text", async () => {
    const { token } = await setup();
    const add = (note: string) => guestAddLine(token, undefined, { itemId: tea, note, clientKey: key() });
    await add("  \n\u3000  ");
    await add(" less\n\nice 🧊 <b>please</b> ");
    await add("x".repeat(100));
    expect(await add("x".repeat(101))).toEqual({ ok: false, reason: "invalid" });
    const poll = await guestPoll(token, undefined);
    expect(poll.ok && poll.state.cart.lines.map((l) => l.note)).toEqual([null, "less ice 🧊 <b>please</b>", "x".repeat(100)]);
  });

  test("after the table turns over, the previous party's page can't touch the new cart but can see its own visit", async () => {
    const { branchId, table, session, token } = await setup();
    const old = session.guestKey;
    expect(await guestPoll(token, undefined, old)).toMatchObject({ ok: true });
    expect(await getEndedVisit(token, old)).toBeNull(); // 还在用餐
    await closeSession(branchId, session.id);
    expect(await getEndedVisit(token, old)).toEqual({ sessionId: session.id, branchId });
    await clearSession(branchId, session.id);
    const next = await openTable(branchId, { tableId: table.id });
    expect(await guestPoll(token, undefined, old)).toEqual({ ok: false, reason: "closed" });
    expect(await guestAddLine(token, undefined, { itemId: tea, clientKey: key() }, old)).toEqual({ ok: false, reason: "closed" });
    expect(await guestRequest(token, undefined, ask("help", true), old)).toEqual({ ok: false, reason: "closed" });
    expect(await rowsOf(next.id)).toEqual([]);
    expect(await getEndedVisit(token, old)).toEqual({ sessionId: session.id, branchId });
    expect(await getEndedVisit(token, "nonsense")).toBeNull();
    expect(await getEndedVisit(token, next.guestKey)).toBeNull();
    expect(await getEndedVisit(token, old, new Date(Date.now() + 13 * 3_600_000))).toBeNull();
  });
});

describe("an old page after the party moved tables (D41)", () => {
  test("says which table while open, shows the visit once closed, and only within the same branch", async () => {
    const { branchId, session, token } = await setup();
    const other = await setup();
    const area = await createArea(branchId, { name: { en: "Patio" } });
    const next = await createTable(branchId, { areaId: area.id, code: "R2", capacityMax: 4 });
    await moveSession(branchId, session.id, next.id);

    expect(await getEndedVisit(token, session.guestKey)).toEqual({ movedTo: "R2" });
    expect(await getEndedVisit(next.qrToken, session.guestKey)).toBeNull(); // 就在这张桌用餐中
    expect(await getEndedVisit(other.token, session.guestKey)).toBeNull(); // 别店的码配本店的凭据

    await closeSession(branchId, session.id);
    expect(await getEndedVisit(token, session.guestKey)).toEqual({ sessionId: session.id, branchId });
    expect(await getEndedVisit(other.token, session.guestKey)).toBeNull();
  });
});

describe("品牌隔离", () => {
  test("别家品牌的呼叫和用餐：读不到，也动不了", async () => {
    const { branchId, session, token } = await setup();
    await setServiceRequest(session.id, "water", true);
    const [asked] = await db.update(serviceRequests).set({ brandId: 2 }).where(eq(serviceRequests.sessionId, session.id)).returning();
    expect(await listGuestRequests(session.id)).toEqual([]);
    await expect(resolveRequest(branchId, asked!.id, null)).rejects.toBeInstanceOf(RequestNotFoundError);

    await db.update(tableSessions).set({ brandId: 2 }).where(eq(tableSessions.id, session.id));
    await expect(setServiceRequest(session.id, "water", false)).rejects.toThrow();
    await db.update(tableSessions).set({ status: "closed", closedAt: new Date() }).where(eq(tableSessions.id, session.id));
    expect(await getEndedVisit(token, session.guestKey)).toBeNull();
    const [after] = await db.select().from(serviceRequests).where(eq(serviceRequests.id, asked!.id));
    expect(after!.resolvedAt).toBeNull();
  });
});
