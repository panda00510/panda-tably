import { eq, inArray } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem, setBranchItem, setItemActive, updateItem } from "@/modules/hq-menu";
import {
  addCartLine,
  getCart,
  getOpenSession,
  getOrderingSessionByToken,
  ItemUnavailableError,
  listOrders,
  SessionClosedError,
  changeCartLineQuantity,
  setCartLineQuantity,
  submitCart,
} from "./cart";
import { orderBatches, tableSessions } from "./schema";
import { closeSession, openTable } from "./service";

// 测试库在各测试文件间共享：只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let rice = 0; // 6.80，选项组：辣度必选 1 个（不辣 / 辣 +0.50）
let tea = 0; // 2.00，无选项
const SPICE = "spice000000a";
const MILD = "mild00000000";
const HOT = "hot000000000";

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Cart test ${suffix}` } })).id;
  rice = (
    await createItem({
      categoryId,
      name: { en: "Rice", zh: "饭" },
      priceCents: 680,
      optionGroups: [
        {
          id: SPICE,
          name: { en: "Spice", zh: "辣度" },
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: MILD, name: { en: "Mild", zh: "不辣" }, priceDeltaCents: 0 },
            { id: HOT, name: { en: "Hot", zh: "辣" }, priceDeltaCents: 50 },
          ],
        },
      ],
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

/** 一家新门店、一张桌，已开台。 */
async function setup() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `cart-${suffix}-${branchIds.length}`, name: { en: "Cart test" } })
    .returning();
  branchIds.push(b!.id);
  const area = await createArea(b!.id, { name: { en: "Hall" } });
  const table = await createTable(b!.id, { areaId: area.id, code: "C1", capacityMax: 4 });
  const session = await openTable(b!.id, { tableId: table.id });
  return { branchId: b!.id, table, session };
}

let n = 0;
const key = () => `key-${suffix}-${n++}`;
const riceHot = { itemId: 0, options: { [SPICE]: [HOT] } };

describe("cart", () => {
  test("lines are priced server-side with options; subtotal and version follow every change", async () => {
    const { session } = await setup();
    let cart = await addCartLine(session.id, { ...riceHot, itemId: rice, quantity: 2, clientKey: key() });
    cart = await addCartLine(session.id, { itemId: tea, clientKey: key(), note: "  less sugar " });
    expect(cart.version).toBe(2);
    expect(cart.lines).toMatchObject([
      { itemId: rice, quantity: 2, unitPriceCents: 730, problem: null, options: [{ group: { zh: "辣度" }, option: { zh: "辣" }, priceDeltaCents: 50 }] },
      { itemId: tea, quantity: 1, unitPriceCents: 200, note: "less sugar" },
    ]);
    expect(cart.subtotalCents).toBe(730 * 2 + 200);

    cart = await setCartLineQuantity(session.id, cart.lines[0]!.id, 3);
    expect(cart.lines[0]!.quantity).toBe(3);
    cart = await setCartLineQuantity(session.id, cart.lines[1]!.id, 0);
    expect(cart.lines).toHaveLength(1);
    expect(cart.version).toBe(4);
    // 行已被同桌别人删掉：什么也不做，版本不变
    cart = await setCartLineQuantity(session.id, 999_999_999, 2);
    expect(cart.version).toBe(4);
  });

  test("+/- from several phones at once all add up; the same change key counts once; clamped to 0–20", async () => {
    const { session } = await setup();
    const { lines } = await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const line = lines[0]!.id;
    await Promise.all(Array.from({ length: 4 }, () => changeCartLineQuantity(session.id, line, 1, key())));
    expect((await getCart(session.id)).lines[0]!.quantity).toBe(5);
    const k = key();
    await Promise.all([changeCartLineQuantity(session.id, line, 1, k), changeCartLineQuantity(session.id, line, 1, k)]);
    expect((await getCart(session.id)).lines[0]!.quantity).toBe(6);
    expect((await changeCartLineQuantity(session.id, line, 20, key())).lines[0]!.quantity).toBe(20);
    const gone = await changeCartLineQuantity(session.id, line, -20, key());
    expect(gone.lines).toHaveLength(0);
    const v = gone.version;
    expect((await changeCartLineQuantity(session.id, line, 1, key())).version).toBe(v); // 行已不在：什么也不做
    await expect(changeCartLineQuantity(session.id, line, 0, key())).rejects.toBeInstanceOf(ZodError);
  });

  test("the same clientKey retried (even concurrently) adds one line", async () => {
    const { session } = await setup();
    const k = key();
    await Promise.all(Array.from({ length: 5 }, () => addCartLine(session.id, { itemId: tea, clientKey: k })));
    expect((await getCart(session.id)).lines).toHaveLength(1);
  });

  test("an add retried after someone else sent the cart does not put the dish back", async () => {
    const { session } = await setup();
    const clientKey = key();
    const cart = await addCartLine(session.id, { itemId: tea, clientKey });
    await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
    expect((await addCartLine(session.id, { itemId: tea, clientKey })).lines).toEqual([]);
  });

  test("retrying the add of the 50th line succeeds instead of saying the cart is full", async () => {
    const { session } = await setup();
    for (let i = 0; i < 49; i++) await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const clientKey = key();
    await addCartLine(session.id, { itemId: tea, clientKey });
    await expect(addCartLine(session.id, { itemId: tea, clientKey })).resolves.toMatchObject({ lines: { length: 50 } });
  });

  test("two phones adding at once never overwrite each other", async () => {
    const { session } = await setup();
    await Promise.all(Array.from({ length: 8 }, (_, i) => addCartLine(session.id, { itemId: tea, quantity: (i % 3) + 1, clientKey: key() })));
    const cart = await getCart(session.id);
    expect(cart.lines).toHaveLength(8);
    expect(cart.version).toBe(8);
  });

  test("rejects dishes that cannot be ordered and bad option picks", async () => {
    const { branchId, session } = await setup();
    await expect(addCartLine(session.id, { itemId: rice, clientKey: key() })).rejects.toMatchObject({ reason: "badOptions" });
    await expect(addCartLine(session.id, { itemId: rice, options: { [SPICE]: [MILD, HOT] }, clientKey: key() })).rejects.toBeInstanceOf(
      ItemUnavailableError,
    );
    await setBranchItem(branchId, tea, { soldOut: true });
    await expect(addCartLine(session.id, { itemId: tea, clientKey: key() })).rejects.toMatchObject({ reason: "soldOut" });
    await setBranchItem(branchId, tea, { soldOut: false, enabled: false });
    await expect(addCartLine(session.id, { itemId: tea, clientKey: key() })).rejects.toMatchObject({ reason: "unavailable" });
    await expect(addCartLine(session.id, { itemId: tea, quantity: 21, clientKey: key() })).rejects.toBeInstanceOf(ZodError);
    expect((await getCart(session.id)).lines).toHaveLength(0);
  });

  test("a closed session takes no more orders", async () => {
    const { branchId, session } = await setup();
    await closeSession(branchId, session.id);
    await expect(addCartLine(session.id, { itemId: tea, clientKey: key() })).rejects.toBeInstanceOf(SessionClosedError);
    await expect(submitCart(session.id, { expectedVersion: 0, idempotencyKey: key() })).rejects.toBeInstanceOf(SessionClosedError);
  });

  test("finds the open session by the table's QR token, and nothing once the table is closed", async () => {
    const { branchId, table, session } = await setup();
    expect((await getOrderingSessionByToken(table.qrToken))?.session.id).toBe(session.id);
    expect((await getOpenSession(table.id))?.id).toBe(session.id);
    expect(await getOrderingSessionByToken("no-such-token")).toBeNull();
    await closeSession(branchId, session.id);
    expect(await getOrderingSessionByToken(table.qrToken)).toBeNull();
  });
});

describe("submitCart", () => {
  test("turns the cart into a batch with a multilingual price snapshot and empties the cart", async () => {
    const { session } = await setup();
    await addCartLine(session.id, { ...riceHot, itemId: rice, quantity: 2, clientKey: key() });
    const cart = await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const result = await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
    expect(result).toMatchObject({ ok: true, seq: 1, replayed: false, cart: { lines: [] } });

    // 下单后总部改名改价，快照不变
    await updateItem(rice, { categoryId, name: { en: "Renamed" }, priceCents: 999, optionGroups: [] });
    const [batch] = await listOrders(session.id);
    expect(batch).toMatchObject({ seq: 1, subtotalCents: 730 * 2 + 200, status: "submitted" });
    expect(batch!.lines).toMatchObject([
      { itemId: rice, name: { en: "Rice", zh: "饭" }, unitPriceCents: 730, quantity: 2, lineTotalCents: 1460, options: [{ option: { en: "Hot" } }] },
      { itemId: tea, name: { en: "Tea" }, unitPriceCents: 200, quantity: 1, lineTotalCents: 200 },
    ]);
    await updateItem(rice, {
      categoryId,
      name: { en: "Rice", zh: "饭" },
      priceCents: 680,
      optionGroups: [
        {
          id: SPICE,
          name: { en: "Spice", zh: "辣度" },
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: MILD, name: { en: "Mild", zh: "不辣" }, priceDeltaCents: 0 },
            { id: HOT, name: { en: "Hot", zh: "辣" }, priceDeltaCents: 50 },
          ],
        },
      ],
    });
  });

  test("two phones submitting at the same time produce exactly one batch", async () => {
    const { session } = await setup();
    const cart = await addCartLine(session.id, { itemId: tea, quantity: 2, clientKey: key() });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "stale")).toBe(true);
    expect(await listOrders(session.id)).toHaveLength(1);
  });

  test("a retried submit with the same key returns the same batch instead of ordering twice", async () => {
    const { session } = await setup();
    const cart = await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const k = key();
    const [a, b] = await Promise.all([
      submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: k }),
      submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: k }),
    ]);
    expect(a.ok && b.ok && a.batchId === b.batchId).toBe(true);
    expect([a, b].filter((r) => r.ok && r.replayed)).toHaveLength(1);
    expect(await listOrders(session.id)).toHaveLength(1);
  });

  test("stale when someone else changed the cart after you looked; empty cart is refused", async () => {
    const { session } = await setup();
    const seen = await addCartLine(session.id, { itemId: tea, clientKey: key() });
    await addCartLine(session.id, { itemId: tea, quantity: 2, clientKey: key() }); // 同桌另一部手机
    const stale = await submitCart(session.id, { expectedVersion: seen.version, idempotencyKey: key() });
    expect(stale).toMatchObject({ ok: false, reason: "stale" });
    expect(stale.cart.lines).toHaveLength(2); // 带回最新购物车，食客确认后再提交
    const ok = await submitCart(session.id, { expectedVersion: stale.cart.version, idempotencyKey: key() });
    expect(ok).toMatchObject({ ok: true, seq: 1 });
    expect(await submitCart(session.id, { expectedVersion: ok.cart.version, idempotencyKey: key() })).toMatchObject({ ok: false, reason: "empty" });
  });

  test("a dish sold out after it was added blocks the submit and is flagged, not silently dropped", async () => {
    const { branchId, session } = await setup();
    await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const cart = await addCartLine(session.id, { ...riceHot, itemId: rice, clientKey: key() });
    await setBranchItem(branchId, tea, { soldOut: true });
    const view = await getCart(session.id);
    expect(view.lines.find((l) => l.itemId === tea)).toMatchObject({ problem: "soldOut", unitPriceCents: null });
    expect(view.subtotalCents).toBe(730);

    const result = await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
    expect(result).toMatchObject({ ok: false, reason: "unavailable", lineIds: [cart.lines[0]!.id] });
    expect(await listOrders(session.id)).toHaveLength(0);

    // 食客删掉售罄的行再提交
    const after = await setCartLineQuantity(session.id, cart.lines[0]!.id, 0);
    expect(await submitCart(session.id, { expectedVersion: after.version, idempotencyKey: key() })).toMatchObject({ ok: true });
    await setBranchItem(branchId, tea, { soldOut: false });
  });

  test("a price that differs from what the guest saw stops the submit; confirming the new price orders at that price (D39)", async () => {
    const { branchId, session } = await setup();
    await addCartLine(session.id, { itemId: tea, clientKey: key() });
    const cart = await addCartLine(session.id, { ...riceHot, itemId: rice, clientKey: key() });
    const seen = (c: typeof cart) => c.lines.map((l): [number, number] => [l.id, l.unitPriceCents!]);
    const k = key();
    for (const priceCents of [250, 150]) {
      // 涨价、降价都先提醒
      await setBranchItem(branchId, tea, { priceOverrideCents: priceCents });
      const refused = await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: k, seenPrices: seen(cart) });
      expect(refused).toMatchObject({ ok: false, reason: "price_changed", cart: { version: cart.version, subtotalCents: priceCents + 730 } });
      expect(await listOrders(session.id)).toHaveLength(0);
    }
    const now = await getCart(session.id);
    expect(await submitCart(session.id, { expectedVersion: now.version, idempotencyKey: k, seenPrices: seen(now) })).toMatchObject({ ok: true, replayed: false });
    // 下单之后又改价：同一次提交的重试仍然当成功，不会变成「价格变了」
    await setBranchItem(branchId, tea, { priceOverrideCents: 300 });
    expect(await submitCart(session.id, { expectedVersion: now.version, idempotencyKey: k, seenPrices: seen(now) })).toMatchObject({ ok: true, replayed: true });
    expect((await listOrders(session.id)).map((o) => o.subtotalCents)).toEqual([880]);
  });

  test("an archived dish in the cart is flagged unavailable", async () => {
    const { session } = await setup();
    const extra = (await createItem({ categoryId, name: { en: "Seasonal" }, priceCents: 300 })).id;
    await addCartLine(session.id, { itemId: extra, clientKey: key() });
    await setItemActive(extra, false);
    expect((await getCart(session.id)).lines[0]).toMatchObject({ problem: "unavailable", name: { en: "Seasonal" } });
  });

  test("batches in one session are numbered 1, 2, 3 in order", async () => {
    const { session } = await setup();
    for (const expected of [1, 2, 3]) {
      const cart = await addCartLine(session.id, { itemId: tea, clientKey: key() });
      expect(await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() })).toMatchObject({ ok: true, seq: expected });
    }
    expect((await listOrders(session.id)).map((b) => b.seq)).toEqual([1, 2, 3]);
  });
});
