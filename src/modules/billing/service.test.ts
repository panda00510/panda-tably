import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem, updateItem } from "@/modules/hq-menu";
import { addCartLine, clearSession, closeSession, listLiveSessions, listOrders, openTable, SessionClosedError, SessionNotFoundError, SessionStateError, submitCart } from "@/modules/qr-ordering";
import { listMethodChanges, settledSessionIds } from "./closing";
import { billMethodChanges, bills, taxRules, unpaidClosures } from "./schema";
import { billError, calculateBill, cancelDish, closeWithoutPayment, correctPaymentMethod, DEFAULT_TAX_RULES, generateBill, getBill, getTaxRules, hasUnpaidOrders, listTaxRules, markBillPaid, MissingTaxRulesError, replaceTaxRules, seedDefaultTaxRules } from "./index";

// 测试库在各测试文件间共享：只建、只删自己的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let feast = 0; // $50.00
let tea = 0; // $2.00
let n = 0;
const key = () => `bl-${suffix}-${n++}`;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Billing test ${suffix}` } })).id;
  feast = (await createItem({ categoryId, name: { en: "Feast", zh: "盛宴" }, priceCents: 5000 })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea", zh: "茶" }, priceCents: 200 })).id;
});

afterAll(async () => {
  if (branchIds.length) {
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const made = await db.select({ id: bills.id }).from(bills).where(inArray(bills.branchId, branchIds));
    if (made.length) await db.delete(billMethodChanges).where(inArray(billMethodChanges.billId, made.map((b) => b.id)));
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(taxRules).where(inArray(taxRules.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

/** 新门店（可选是否带默认税费）+ 一个区域。 */
async function newBranch(withRules = true) {
  const [b] = await db
    .insert(branches)
    .values({ slug: `bil-${suffix}-${branchIds.length}`, name: { en: "Billing test" } })
    .returning();
  branchIds.push(b!.id);
  if (withRules) await seedDefaultTaxRules(b!.id);
  return { branchId: b!.id, area: await createArea(b!.id, { name: { en: "Hall" } }) };
}

let tableN = 0;
/** 开一桌。 */
async function seat(branchId: number, areaId: number) {
  const table = await createTable(branchId, { areaId, code: `T${tableN++}`, capacityMax: 4 });
  const session = await openTable(branchId, { tableId: table.id });
  return { table, session };
}

/** 往会话里下一批单。 */
async function order(sessionId: number, items: { itemId: number; quantity?: number }[]) {
  let cart = await addCartLine(sessionId, { ...items[0]!, clientKey: key() });
  for (const i of items.slice(1)) cart = await addCartLine(sessionId, { ...i, clientKey: key() });
  const sent = await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
  if (!sent.ok) throw new Error("submit failed");
}

const statusOf = async (sessionId: number) => (await db.select().from(tableSessions).where(eq(tableSessions.id, sessionId)))[0]!.status;

describe("generateBill", () => {
  test("dine-in $100: Service Charge 10.00, GST 9.90 on 110.00, total 119.90 — equals calculateBill", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast, quantity: 2 }]);
    const bill = await generateBill(branchId, session.id);
    expect(bill).toMatchObject({ status: "open", orderType: "dine_in", subtotalCents: 10_000, totalCents: 11_990, paymentMethod: null, paidAt: null });
    expect(bill.charges.map((c) => [c.name, c.rateBp, c.baseCents, c.amountCents])).toEqual([
      ["Service Charge", 1000, 10_000, 1000],
      ["GST", 900, 11_000, 990],
    ]);
    expect(bill).toMatchObject(calculateBill(10_000, DEFAULT_TAX_RULES.dine_in));
    expect(bill.lines).toMatchObject([{ batchSeq: 1, name: { en: "Feast", zh: "盛宴" }, unitPriceCents: 5000, quantity: 2, lineTotalCents: 10_000 }]);
    expect(bill.tableCode).toMatch(/^T\d+$/);
  });

  test("takeaway: GST only; order type sticks to the bill on regeneration", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast, quantity: 2 }]);
    const bill = await generateBill(branchId, session.id, "takeaway");
    expect(bill).toMatchObject({ orderType: "takeaway", subtotalCents: 10_000, totalCents: 10_900 });
    expect(bill.charges).toEqual([{ name: "GST", rateBp: 900, baseCents: 10_000, amountCents: 900 }]);
    expect((await generateBill(branchId, session.id)).orderType).toBe("takeaway");
  });

  test("rounding follows calculateBill for odd totals across several batches", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: tea, quantity: 3 }]);
    await order(session.id, [{ itemId: tea }, { itemId: feast }]);
    const bill = await generateBill(branchId, session.id);
    const subtotal = 3 * 200 + 200 + 5000;
    expect(bill.subtotalCents).toBe(subtotal);
    expect(bill.totalCents).toBe(calculateBill(subtotal, DEFAULT_TAX_RULES.dine_in).totalCents);
    expect(bill.lines.map((l) => l.batchSeq)).toEqual([1, 2, 2]);
  });

  test("an empty session still gets a zero bill", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    const bill = await generateBill(branchId, session.id);
    expect(bill).toMatchObject({ subtotalCents: 0, totalCents: 0, lines: [] });
    expect(bill.charges.map((c) => c.amountCents)).toEqual([0, 0]);
  });

  test("regenerating before payment reflects new batches and keeps one bill row", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    const first = await generateBill(branchId, session.id);
    await order(session.id, [{ itemId: tea, quantity: 2 }]);
    const second = await generateBill(branchId, session.id);
    expect(second.id).toBe(first.id);
    expect(second.subtotalCents).toBe(5400);
    expect(second.lines).toHaveLength(2);
    expect((await db.select().from(bills).where(eq(bills.sessionId, session.id))).length).toBe(1);
  });

  test("menu rename / reprice does not change the bill lines (snapshot)", async () => {
    const { branchId, area } = await newBranch();
    const item = await createItem({ categoryId, name: { en: "Soup", zh: "汤" }, priceCents: 1000 });
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: item.id }]);
    const before = await generateBill(branchId, session.id);
    await updateItem(item.id, { categoryId, name: { en: "Soup deluxe" }, priceCents: 9999 });
    const after = await generateBill(branchId, session.id);
    expect(after.lines).toEqual(before.lines);
    expect(after.totalCents).toBe(before.totalCents);
    expect(after.lines[0]).toMatchObject({ name: { en: "Soup", zh: "汤" }, unitPriceCents: 1000 });
  });

  test("tax rule changes apply to an open bill on regeneration, but never to a paid one", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast, quantity: 2 }]);
    expect((await generateBill(branchId, session.id)).totalCents).toBe(11_990);
    await replaceTaxRules(branchId, "dine_in", [{ name: "GST", rateBp: 800, cascading: true }]);
    expect((await generateBill(branchId, session.id)).totalCents).toBe(10_800);
    const paid = await markBillPaid(branchId, session.id, { method: "cash" });
    expect(paid.ok && paid.bill.totalCents).toBe(10_800);
    await replaceTaxRules(branchId, "dine_in", [{ name: "GST", rateBp: 1500, cascading: true }]);
    const frozen = await generateBill(branchId, session.id);
    expect(frozen).toMatchObject({ status: "paid", totalCents: 10_800 });
    expect(frozen.charges).toEqual([{ name: "GST", rateBp: 800, baseCents: 10_000, amountCents: 800 }]);
  });

  test("missing tax rules: error, and no bill row is left behind", async () => {
    const { branchId, area } = await newBranch(false);
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    await expect(generateBill(branchId, session.id)).rejects.toBeInstanceOf(MissingTaxRulesError);
    await expect(markBillPaid(branchId, session.id, { method: "cash" })).rejects.toBeInstanceOf(MissingTaxRulesError);
    expect(await getBill(branchId, session.id)).toBeNull();
    expect(await statusOf(session.id)).toBe("open"); // 付款失败，桌没被关
    // 只缺外带：堂食照常
    await db.insert(taxRules).values(DEFAULT_TAX_RULES.dine_in.map((r, i) => ({ branchId, orderType: "dine_in" as const, seq: i + 1, ...r })));
    expect((await generateBill(branchId, session.id)).totalCents).toBe(calculateBill(5000, DEFAULT_TAX_RULES.dine_in).totalCents);
    await expect(generateBill(branchId, session.id, "takeaway")).rejects.toMatchObject({ orderType: "takeaway" });
  });

  test("a cleared session without a bill cannot be billed; a paid bill stays readable after clearing", async () => {
    const { branchId, area } = await newBranch();
    const a = await seat(branchId, area.id);
    await closeSession(branchId, a.session.id);
    await clearSession(branchId, a.session.id);
    await expect(generateBill(branchId, a.session.id)).rejects.toBeInstanceOf(SessionStateError);

    const b = await seat(branchId, area.id);
    await order(b.session.id, [{ itemId: tea }]);
    await markBillPaid(branchId, b.session.id, { method: "card" });
    await clearSession(branchId, b.session.id);
    expect(await generateBill(branchId, b.session.id)).toMatchObject({ status: "paid", paymentMethod: "card" });
  });
});

describe("branch scoping", () => {
  test("another branch can neither see, generate nor pay this session's bill", async () => {
    const one = await newBranch();
    const two = await newBranch();
    const { session } = await seat(one.branchId, one.area.id);
    await order(session.id, [{ itemId: feast }]);
    await generateBill(one.branchId, session.id);

    expect(await getBill(two.branchId, session.id)).toBeNull();
    await expect(generateBill(two.branchId, session.id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(markBillPaid(two.branchId, session.id, { method: "cash" })).rejects.toBeInstanceOf(SessionNotFoundError);
    expect(await hasUnpaidOrders(two.branchId, session.id)).toBe(false);
    expect(await hasUnpaidOrders(one.branchId, session.id)).toBe(true);
    expect((await getBill(one.branchId, session.id))?.status).toBe("open");
    expect(await statusOf(session.id)).toBe("open");
  });

  test("each branch uses its own tax rules", async () => {
    const one = await newBranch();
    const two = await newBranch();
    await replaceTaxRules(two.branchId, "dine_in", [{ name: "VAT", rateBp: 2000, cascading: false }]);
    const a = await seat(one.branchId, one.area.id);
    const b = await seat(two.branchId, two.area.id);
    await order(a.session.id, [{ itemId: feast }]);
    await order(b.session.id, [{ itemId: feast }]);
    expect((await generateBill(one.branchId, a.session.id)).totalCents).toBe(calculateBill(5000, DEFAULT_TAX_RULES.dine_in).totalCents);
    expect((await generateBill(two.branchId, b.session.id)).totalCents).toBe(6000);
  });
});

describe("markBillPaid", () => {
  test("freezes the bill, records method / time / staff-less payer, closes the session (needs cleaning)", async () => {
    const { branchId, area } = await newBranch();
    const { session, table } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast, quantity: 2 }]);
    const now = new Date();
    const r = await markBillPaid(branchId, session.id, { method: "card", expectedTotalCents: 11_990 }, now);
    expect(r).toMatchObject({ ok: true, changed: true, bill: { status: "paid", paymentMethod: "card", totalCents: 11_990 } });
    expect(r.ok && r.bill.paidAt?.getTime()).toBe(now.getTime());
    expect(await statusOf(session.id)).toBe("closed");
    expect((await listLiveSessions(branchId)).find((s) => s.tableId === table.id)?.status).toBe("closed");
    // 已关台：食客不能再加菜或提交
    await expect(addCartLine(session.id, { itemId: tea, clientKey: key() })).rejects.toBeInstanceOf(SessionClosedError);
    expect(await hasUnpaidOrders(branchId, session.id)).toBe(false);
  });

  test("a guest order placed after the bill was shown makes the total stale: nothing is paid, the bill is refreshed", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    const shown = await generateBill(branchId, session.id);
    await order(session.id, [{ itemId: tea }]);
    const r = await markBillPaid(branchId, session.id, { method: "cash", expectedTotalCents: shown.totalCents });
    expect(r).toMatchObject({ ok: false, reason: "stale" });
    expect(!r.ok && r.bill.totalCents).toBe(calculateBill(5200, DEFAULT_TAX_RULES.dine_in).totalCents);
    expect((await getBill(branchId, session.id))?.status).toBe("open");
    expect(await statusOf(session.id)).toBe("open");
    // 看过新合计后再点：成功
    const again = await markBillPaid(branchId, session.id, { method: "cash", expectedTotalCents: !r.ok ? r.bill.totalCents : 0 });
    expect(again).toMatchObject({ ok: true, changed: true });
  });

  // D36 起 $0 不再记成「已付」：应收为零时只能走不收款关台。
  test("an empty table can't be 'paid' for zero: nothing is recorded, it closes without payment", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    expect(await markBillPaid(branchId, session.id, { method: "other" })).toMatchObject({ ok: false, reason: "nothing_due", bill: { status: "open", totalCents: 0 } });
    expect(await statusOf(session.id)).toBe("open");
    expect(await closeWithoutPayment(branchId, session.id)).toBe(true);
    expect(await statusOf(session.id)).toBe("closed");
  });

  test("paying twice is idempotent: the first method wins", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    await markBillPaid(branchId, session.id, { method: "cash" });
    const again = await markBillPaid(branchId, session.id, { method: "card" });
    expect(again).toMatchObject({ ok: true, changed: false, bill: { paymentMethod: "cash" } });
  });

  test("rejects unknown payment methods", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await expect(markBillPaid(branchId, session.id, { method: "bitcoin" as never })).rejects.toThrow();
    expect(await statusOf(session.id)).toBe("open");
  });

  test("plain close with unpaid orders is detectable; empty tables and paid tables are not 'unpaid'", async () => {
    const { branchId, area } = await newBranch();
    const empty = await seat(branchId, area.id);
    const busy = await seat(branchId, area.id);
    await order(busy.session.id, [{ itemId: tea }]);
    expect(await hasUnpaidOrders(branchId, empty.session.id)).toBe(false);
    expect(await hasUnpaidOrders(branchId, busy.session.id)).toBe(true);
    await generateBill(branchId, busy.session.id); // 有账单但没付，仍算未付
    expect(await hasUnpaidOrders(branchId, busy.session.id)).toBe(true);
    await markBillPaid(branchId, busy.session.id, { method: "cash" });
    expect(await hasUnpaidOrders(branchId, busy.session.id)).toBe(false);
  });
});

describe("concurrency", () => {
  test("8 staff pressing 'mark paid' together: exactly one state change, one paid bill", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => markBillPaid(branchId, session.id, { method: i % 2 ? "cash" : "card" })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.ok && r.bill.paymentMethod)).size).toBe(1); // 都看到同一个付款方式
    expect((await db.select().from(bills).where(eq(bills.sessionId, session.id))).length).toBe(1);
    expect(await statusOf(session.id)).toBe("closed");
  });

  test("8 simultaneous generate calls on a fresh session create exactly one bill", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    const out = await Promise.all(Array.from({ length: 8 }, () => generateBill(branchId, session.id)));
    expect(new Set(out.map((b) => b.id)).size).toBe(1);
    expect((await db.select().from(bills).where(eq(bills.sessionId, session.id))).length).toBe(1);
  });

  test("a guest submit racing with 'mark paid': the order is either on the paid bill or rejected, never lost", async () => {
    for (let round = 0; round < 4; round++) {
      const { branchId, area } = await newBranch();
      const { session } = await seat(branchId, area.id);
      await order(session.id, [{ itemId: feast }]);
      const cart = await addCartLine(session.id, { itemId: tea, clientKey: key() });
      const [submit, pay] = await Promise.all([
        submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() }).then(
          (r) => (r.ok ? "submitted" : "stale"),
          (e) => (e instanceof SessionClosedError ? "closed" : Promise.reject(e)),
        ),
        markBillPaid(branchId, session.id, { method: "cash" }),
      ]);
      const bill = await getBill(branchId, session.id);
      expect(pay.ok).toBe(true);
      expect(bill?.status).toBe("paid");
      // 提交成功 ⇒ 一定算进了已付账单；被拒 ⇒ 账单里没有
      expect(bill?.subtotalCents).toBe(submit === "submitted" ? 5200 : 5000);
    }
  });

  test("concurrent rule saves for one branch never interleave: the result is exactly one of the submitted sets", async () => {
    const { branchId } = await newBranch();
    const sets = [1, 2, 3, 4, 5, 6].map((k) => Array.from({ length: k }, (_, i) => ({ name: `R${k}-${i}`, rateBp: 100 * k, cascading: i % 2 === 0 })));
    await Promise.all(sets.map((s) => replaceTaxRules(branchId, "dine_in", s)));
    const rules = await getTaxRules(branchId, "dine_in");
    expect(sets.some((s) => JSON.stringify(s) === JSON.stringify(rules))).toBe(true);
    expect((await listTaxRules(branchId)).takeaway).toEqual(DEFAULT_TAX_RULES.takeaway); // 另一类型不受影响
  });
});

describe("tax rules", () => {
  test("seedDefaultTaxRules fills missing types only and never mixes into a custom set", async () => {
    const { branchId } = await newBranch(false);
    await replaceTaxRules(branchId, "dine_in", [{ name: "Only", rateBp: 500, cascading: false }]);
    expect(await seedDefaultTaxRules(branchId)).toEqual(["takeaway"]);
    expect(await getTaxRules(branchId, "dine_in")).toEqual([{ name: "Only", rateBp: 500, cascading: false }]);
    expect(await getTaxRules(branchId, "takeaway")).toEqual(DEFAULT_TAX_RULES.takeaway);
    expect(await seedDefaultTaxRules(branchId)).toEqual([]);
  });

  test("replaceTaxRules validates input and leaves the old rules untouched on failure", async () => {
    const { branchId } = await newBranch();
    const bad = [[], [{ name: "X", rateBp: 10_001, cascading: true }], [{ name: " ", rateBp: 1, cascading: true }], [{ name: "X", rateBp: 9.5, cascading: true }], Array.from({ length: 11 }, () => ({ name: "X", rateBp: 1, cascading: false }))];
    for (const input of bad) await expect(replaceTaxRules(branchId, "dine_in", input)).rejects.toThrow();
    expect(await getTaxRules(branchId, "dine_in")).toEqual(DEFAULT_TAX_RULES.dine_in);
  });

  test("a 0% rule is a valid way to say 'no tax' (empty is not)", async () => {
    const { branchId, area } = await newBranch();
    await replaceTaxRules(branchId, "dine_in", [{ name: "None", rateBp: 0, cascading: false }]);
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    expect(await generateBill(branchId, session.id)).toMatchObject({ subtotalCents: 5000, totalCents: 5000 });
  });

  test("database constraints hold even when bypassing the service", async () => {
    const { branchId, area } = await newBranch();
    const row = { branchId, orderType: "dine_in" as const, name: "X", cascading: false };
    await expect(db.insert(taxRules).values({ ...row, seq: 9, rateBp: 10_001 })).rejects.toThrow();
    await expect(db.insert(taxRules).values({ ...row, seq: 9, rateBp: -1 })).rejects.toThrow();
    await expect(db.insert(taxRules).values({ ...row, seq: 1, rateBp: 100 })).rejects.toThrow(); // (branch, type, seq) 唯一：seq 1 已被默认规则占用
    await expect(db.insert(taxRules).values({ ...row, orderType: "delivery" as never, seq: 9, rateBp: 1 })).rejects.toThrow();

    const { session } = await seat(branchId, area.id);
    const base = { branchId, sessionId: session.id, orderType: "dine_in" as const, tableCode: "T", lines: [], subtotalCents: 0, charges: [], totalCents: 0 };
    await expect(db.insert(bills).values({ ...base, status: "paid" })).rejects.toThrow(); // 已付必须有时间和方式
    await expect(db.insert(bills).values({ ...base, paymentMethod: "cash" })).rejects.toThrow(); // 未付不能带方式
    await db.insert(bills).values(base);
    await expect(db.insert(bills).values(base)).rejects.toThrow(); // 一个会话一张账单
  });
});

describe("品牌隔离", () => {
  test("别家品牌的账单：日结的改付记录和已结名单里读不到，也改不了付款方式", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    await generateBill(branchId, session.id);
    await markBillPaid(branchId, session.id, { method: "cash" });
    const [bill] = await db.select().from(bills).where(eq(bills.sessionId, session.id));
    expect(await correctPaymentMethod(branchId, bill!.id, { from: "cash", to: "card", requestKey: "brand-key-1" }, null)).toEqual({ ok: true, replayed: false });
    expect(await listMethodChanges([bill!.id])).toHaveLength(1);

    await db.update(bills).set({ brandId: 2 }).where(eq(bills.id, bill!.id));
    await db.update(billMethodChanges).set({ brandId: 2 }).where(eq(billMethodChanges.billId, bill!.id));
    expect(await listMethodChanges([bill!.id])).toEqual([]);
    expect([...(await settledSessionIds([session.id]))]).toEqual([]);
    expect(await correctPaymentMethod(branchId, bill!.id, { from: "card", to: "other", requestKey: "brand-key-2" }, null)).toEqual({ ok: false, reason: "not_found" });
  });

  test("同一个 requestKey 换了内容再发：不当成功，付款方式保持第一次改的", async () => {
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: feast }]);
    await generateBill(branchId, session.id);
    await markBillPaid(branchId, session.id, { method: "cash" });
    const [bill] = await db.select().from(bills).where(eq(bills.sessionId, session.id));
    const change = (to: "card" | "other") => correctPaymentMethod(branchId, bill!.id, { from: "cash", to, requestKey: "same-key-1" }, null);
    expect(await change("card")).toEqual({ ok: true, replayed: false });
    expect(await change("card")).toEqual({ ok: true, replayed: true });
    expect(await change("other")).toEqual({ ok: false, reason: "changed" });
    expect((await db.select().from(bills).where(eq(bills.id, bill!.id)))[0]!.paymentMethod).toBe("card");
  });
});

describe("单桌欠款超过账单金额上限", () => {
  /** 一行 20 份 × $100,000 = $2,000,000，已超过单张账单上限 $1,000,000。 */
  async function overLimit(lines = 1) {
    const gold = (await createItem({ categoryId, name: { en: "Gold", zh: "金" }, priceCents: 10_000_000 })).id;
    const { branchId, area } = await newBranch();
    const { session } = await seat(branchId, area.id);
    await order(session.id, [{ itemId: tea }]);
    await generateBill(branchId, session.id); // 超限之前已经打开过账单
    for (let i = 0; i < lines; i++) await order(session.id, [{ itemId: gold, quantity: 20 }]);
    return { branchId, sessionId: session.id };
  }
  const closureOf = async (sessionId: number) => (await db.select().from(unpaidClosures).where(eq(unpaidClosures.sessionId, sessionId)))[0]!;

  test("打开账单和收款返回业务错误 tooLarge，桌子仍开着", async () => {
    const { branchId, sessionId } = await overLimit();
    await expect(generateBill(branchId, sessionId).catch(billError)).resolves.toBe("tooLarge");
    await expect(markBillPaid(branchId, sessionId, { method: "cash" }).catch(billError)).resolves.toBe("tooLarge");
    expect(await statusOf(sessionId)).toBe("open");
  });

  test("超限的桌仍能退菜，退掉超限的菜后账单可以打开", async () => {
    const { branchId, sessionId } = await overLimit();
    const lineId = (await listOrders(sessionId))[1]!.lines[0]!.id;
    await expect(cancelDish(branchId, sessionId, { lineId, quantity: 1, expectedRemaining: 20, reason: "sold_out", requestKey: key() }, { staffId: null, canCancelServed: true })).resolves.toMatchObject({ ok: true });
    await cancelDish(branchId, sessionId, { lineId, quantity: 19, expectedRemaining: 19, reason: "sold_out", requestKey: key() }, { staffId: null, canCancelServed: true });
    await expect(generateBill(branchId, sessionId)).resolves.toMatchObject({ subtotalCents: 200 });
  });

  test("经理强制关台照常关，核销的含费用合计留空", async () => {
    const { branchId, sessionId } = await overLimit();
    await expect(closeWithoutPayment(branchId, sessionId, { force: true })).resolves.toBe(true);
    expect(await statusOf(sessionId)).toBe("closed");
    expect(await closureOf(sessionId)).toMatchObject({ subtotalCents: 200_000_200, totalCents: null });
  });

  test("欠款超过 int4 时也能强制关台，菜品金额记到 int4 上限", async () => {
    const { branchId, sessionId } = await overLimit(11);
    await expect(closeWithoutPayment(branchId, sessionId, { force: true })).resolves.toBe(true);
    expect(await closureOf(sessionId)).toMatchObject({ subtotalCents: 2_147_483_647, totalCents: null });
  });
});
