import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem, setBranchItem } from "@/modules/hq-menu";
import { listKitchenTickets, markLineServed } from "./kitchen";
import { guestAddLine, guestLimit, guestPoll, guestSetQuantity, guestSubmit, getGuestMenu, isGuestToken, withGuestSession } from "./guest";
import { orderBatches, tableSessions } from "./schema";
import { closeSession, openTable } from "./service";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let rice = 0;
let tea = 0;
const SPICE = "gspice000001";
const MILD = "gmild0000001";

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Guest test ${suffix}` } })).id;
  rice = (
    await createItem({
      categoryId,
      name: { en: "Rice", zh: "饭" },
      description: { en: "Fragrant" },
      priceCents: 680,
      optionGroups: [{ id: SPICE, name: { en: "Spice" }, minSelect: 1, maxSelect: 1, options: [{ id: MILD, name: { en: "Mild" }, priceDeltaCents: 0 }] }],
    })
  ).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
});

afterAll(async () => {
  if (branchIds.length) {
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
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
    .values({ slug: `guest-${suffix}-${branchIds.length}`, name: { en: "Guest test" } })
    .returning();
  branchIds.push(b!.id);
  const area = await createArea(b!.id, { name: { en: "Hall" } });
  const table = await createTable(b!.id, { areaId: area.id, code: "G1", capacityMax: 4 });
  const session = await openTable(b!.id, { tableId: table.id });
  return { branchId: b!.id, table, session, token: table.qrToken };
}

let n = 0;
const key = () => `gkey-${suffix}-${n++}`;
const ip = () => `10.${suffix}.${n++}`;

describe("guest entry points", () => {
  test("a token that is malformed, unknown or for a table that isn't open is just 'closed'", async () => {
    const { token, session, branchId } = await setup();
    for (const bad of ["", "short", "x".repeat(65), "../etc/passwd", 123, null, undefined])
      expect(await withGuestSession(bad, undefined, "read", async () => "ran")).toEqual({ ok: false, reason: "closed" });
    expect(await guestPoll("A".repeat(22), undefined)).toEqual({ ok: false, reason: "closed" });
    expect(await guestPoll(token, undefined)).toMatchObject({ ok: true });
    await closeSession(branchId, session.id);
    expect(await guestPoll(token, undefined)).toEqual({ ok: false, reason: "closed" });
    expect(await guestAddLine(token, undefined, { itemId: tea, clientKey: key() })).toEqual({ ok: false, reason: "closed" });
  });

  test("the session is always resolved from the token, never from the client", async () => {
    const a = await setup();
    const b = await setup();
    // 客户端夹带 sessionId 没有任何作用：加的行落在 token 对应的那一桌
    await guestAddLine(a.token, undefined, { itemId: tea, clientKey: key(), sessionId: b.session.id });
    const stateA = await guestPoll(a.token, undefined);
    const stateB = await guestPoll(b.token, undefined);
    expect(stateA.ok && stateA.state.cart.lines).toHaveLength(1);
    expect(stateB.ok && stateB.state.cart.lines).toHaveLength(0);
    expect(JSON.stringify(stateA)).not.toContain("sessionId");
  });

  test("add → change quantity → submit → ordered list; stale, empty and unavailable come back with the fresh cart", async () => {
    const { branchId, token } = await setup();
    const added = await guestAddLine(token, undefined, { itemId: tea, quantity: 2, clientKey: key() });
    expect(added).toMatchObject({ ok: true, cart: { version: 1, subtotalCents: 400 } });
    if (!added.ok) throw new Error();
    const lineId = added.cart.lines[0]!.id;
    const changed = await guestSetQuantity(token, undefined, lineId, 3);
    expect(changed).toMatchObject({ ok: true, cart: { version: 2, subtotalCents: 600 } });

    // 版本对不上 → stale，带最新购物车
    const stale = await guestSubmit(token, undefined, { expectedVersion: 1, idempotencyKey: key() });
    expect(stale).toMatchObject({ ok: false, reason: "stale", cart: { version: 2 } });

    // 售罄 → 整单拒绝并指出行
    await setBranchItem(branchId, tea, { soldOut: true });
    expect(await guestSubmit(token, undefined, { expectedVersion: 2, idempotencyKey: key() })).toMatchObject({ ok: false, reason: "lines_unavailable", lineIds: [lineId] });
    await setBranchItem(branchId, tea, { soldOut: false });

    const idem = key();
    const sent = await guestSubmit(token, undefined, { expectedVersion: 2, idempotencyKey: idem });
    expect(sent).toMatchObject({ ok: true, seq: 1, replayed: false, cart: { lines: [] }, orders: [{ seq: 1, subtotalCents: 600, lines: [{ quantity: 3 }] }] });
    // 同一次提交重试：同一批
    expect(await guestSubmit(token, undefined, { expectedVersion: 2, idempotencyKey: idem })).toMatchObject({ ok: true, seq: 1, replayed: true });
    expect(await guestSubmit(token, undefined, { expectedVersion: 3, idempotencyKey: key() })).toMatchObject({ ok: false, reason: "empty" });
  });

  test("the ordered list says which dishes are on the table (D32)", async () => {
    const { branchId, token } = await setup();
    await guestAddLine(token, undefined, { itemId: tea, clientKey: key() });
    await guestAddLine(token, undefined, { itemId: tea, quantity: 2, clientKey: key() });
    await guestSubmit(token, undefined, { expectedVersion: 2, idempotencyKey: key() });
    const [ticket] = (await listKitchenTickets(branchId)).open;
    await markLineServed(branchId, ticket!.lines[1]!.id);
    const poll = await guestPoll(token, undefined);
    expect(poll).toMatchObject({ ok: true, state: { orders: [{ status: "submitted", lines: [{ quantity: 1, served: false }, { quantity: 2, served: true }] }] } });
  });

  test("rejects bad input and dishes that can't be added without throwing", async () => {
    const { token, branchId } = await setup();
    expect(await guestAddLine(token, undefined, { itemId: "x", clientKey: "k" })).toEqual({ ok: false, reason: "invalid" });
    expect(await guestSetQuantity(token, undefined, 1, 21)).toEqual({ ok: false, reason: "invalid" });
    expect(await guestAddLine(token, undefined, { itemId: rice, clientKey: key() })).toEqual({ ok: false, reason: "unavailable", why: "badOptions" });
    await setBranchItem(branchId, tea, { soldOut: true });
    expect(await guestAddLine(token, undefined, { itemId: tea, clientKey: key() })).toEqual({ ok: false, reason: "unavailable", why: "soldOut" });
    await setBranchItem(branchId, tea, { soldOut: false });
  });

  test("poll reports sold-out state; the guest menu has only what a diner needs", async () => {
    const { token, branchId } = await setup();
    await setBranchItem(branchId, tea, { soldOut: true, priceOverrideCents: 250 });
    const r = await guestPoll(token, undefined);
    if (!r.ok) throw new Error();
    expect(r.state.availability).toEqual(expect.arrayContaining([[tea, 1, 250], [rice, 0, 680]]));
    const menu = (await getGuestMenu(branchId)).flatMap((c) => c.items);
    const teaItem = menu.find((i) => i.id === tea)!;
    expect(teaItem).toMatchObject({ soldOut: true, priceCents: 250 });
    expect(Object.keys(teaItem).sort()).toEqual(["allergens", "description", "id", "imageUrl", "name", "optionGroups", "priceCents", "soldOut", "spiceLevel", "tags"]);
    await setBranchItem(branchId, tea, { soldOut: false, priceOverrideCents: null });
    await setBranchItem(branchId, rice, { enabled: false });
    expect((await getGuestMenu(branchId)).flatMap((c) => c.items).some((i) => i.id === rice)).toBe(false);
  });
});

describe("rate limiting", () => {
  test("per token: one table's phones share a quota; other tables are unaffected", () => {
    const a = `${suffix}A`.padEnd(22, "a");
    const b = `${suffix}B`.padEnd(22, "b");
    for (let i = 0; i < 200; i++) expect(guestLimit("write", a, undefined).ok).toBe(true);
    const blocked = guestLimit("write", a, undefined);
    expect(blocked).toMatchObject({ ok: false });
    if (!blocked.ok) expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(guestLimit("write", b, undefined).ok).toBe(true);
    expect(guestLimit("read", a, undefined).ok).toBe(true); // 读写各算各的
  });

  test("per IP: rotating tokens from one address is still capped, and a different address isn't", () => {
    const address = ip();
    let allowed = 0;
    for (let i = 0; i < 1600; i++) if (guestLimit("write", `${suffix}-${i}`.padEnd(22, "t"), address).ok) allowed++;
    expect(allowed).toBe(1500);
    expect(guestLimit("write", `${suffix}-other`.padEnd(22, "t"), ip()).ok).toBe(true);
  });

  test("a full restaurant on one WiFi isn't blocked: 25 tables × 8 phones polling every 4 s and adding dishes", () => {
    const address = ip();
    for (let table = 0; table < 25; table++) {
      const token = `${suffix}full${table}`.padEnd(22, "f");
      for (let i = 0; i < 8 * 15; i++) expect(guestLimit("read", token, address).ok).toBe(true);
      for (let i = 0; i < 8 * 5; i++) expect(guestLimit("write", token, address).ok).toBe(true);
    }
  });

  test("token format check", () => {
    expect(isGuestToken("AbC123_-AbC123_-AbC123")).toBe(true);
    expect(isGuestToken("has space in it......")).toBe(false);
  });
});
