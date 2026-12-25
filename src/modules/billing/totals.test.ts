import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, getBusinessDays, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, listOrders, openTable, submitCart } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { listPaidBills, summarizeBills } from "./closing";
import { bills, taxRules } from "./schema";
import { cancelDish, generateBill, markBillPaid } from "./service";
import { getChargeTotalsByBranch, getRevenueByBranchDay } from "./stats";
import { calculateBill, type TaxRule } from "./tax";
import { replaceTaxRules } from "./tax-rules";

// 随机菜价、税率、份数、退菜下，账单、日结、总部看板三处的钱一分不差；营业日边界上的付款恰好算进一天。
// 种子固定，失败能原样重现；换一批数据：SEED=1234 pnpm test src/modules/billing/totals.test.ts
const suffix = Math.random().toString(36).slice(2, 8);
let n = 0;
const key = () => `totals-${suffix}-${n++}`;
let seed = Number(process.env.SEED ?? 7);
const rnd = (max: number) => ((seed = (seed * 48271) % 2147483647), seed % max);

const branchIds: number[] = [];
const categoryIds: number[] = [];

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds)); // 订单行和退菜记录级联删除
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(taxRules).where(inArray(taxRules.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  for (const id of categoryIds) {
    await db.delete(menuItems).where(eq(menuItems.categoryId, id));
    await db.delete(menuCategories).where(eq(menuCategories.id, id));
  }
  await pool.end();
});

/** 营业到凌晨 2 点的门店 + 5 道随机价的菜。 */
async function setup() {
  const branch = await createBranch({ slug: `totals-${suffix}`, name: { en: "Totals test" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "18:00", closesAt: "02:00" })));
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const category = await createCategory({ name: { en: `Totals ${suffix}` } });
  categoryIds.push(category.id);
  const dishes: number[] = [];
  for (let i = 0; i < 5; i++) dishes.push((await createItem({ categoryId: category.id, name: { en: `D${i}` }, priceCents: rnd(5000) + 1 })).id);
  return { branch, areaId: area.id, dishes };
}

/** 新开一张桌，下 1–3 批随机的菜。 */
async function seat(s: Awaited<ReturnType<typeof setup>>) {
  const table = await createTable(s.branch.id, { areaId: s.areaId, code: `M${n++}`, capacityMax: 4 });
  const session = await openTable(s.branch.id, { tableId: table.id });
  for (let batch = rnd(3); batch >= 0; batch--) {
    let version = 0;
    for (let line = rnd(4); line >= 0; line--) version = (await addCartLine(session.id, { itemId: s.dishes[rnd(s.dishes.length)]!, quantity: 1 + rnd(3), clientKey: key() })).version;
    await submitCart(session.id, { expectedVersion: version, idempotencyKey: key() });
  }
  return session.id;
}

const randomRules = (): TaxRule[] => Array.from({ length: 1 + rnd(3) }, (_, i) => ({ name: ["SC", "GST", "Levy"][i]!, rateBp: rnd(2500), cascading: rnd(2) === 1 }));

describe("money adds up across bills, daily closing and the HQ dashboard", () => {
  test("random prices and tax rules; payments on business-day boundaries are counted exactly once", async () => {
    const s = await setup();
    const id = s.branch.id;
    const days = await getBusinessDays(s.branch, "2026-12-10", "2026-12-12");
    // 每个营业日：第一毫秒、中间某刻、最后一毫秒。
    const instants = days.flatMap((d) => [d.from, new Date(d.from.getTime() + 3_600_000 * (1 + rnd(20))), new Date(d.to.getTime() - 1)]);
    const paidIds: number[] = [];
    for (const when of instants) {
      await replaceTaxRules(id, "dine_in", randomRules());
      const sessionId = await seat(s);
      await generateBill(id, sessionId);
      const line = (await listOrders(sessionId))[0]!.lines[0]!;
      if (rnd(2)) await cancelDish(id, sessionId, { lineId: line.id, quantity: 1, expectedRemaining: line.remaining, reason: "sold_out", note: null, requestKey: key() }, { staffId: null, canCancelServed: true });
      const rules = randomRules();
      await replaceTaxRules(id, "dine_in", rules); // 出过账单之后改税率：按付款时的算
      const r = await markBillPaid(id, sessionId, { method: (["cash", "card", "other"] as const)[rnd(3)]! }, when);
      if (!r.ok) continue; // 唯一一道菜被退掉：应收 0，不用付款
      paidIds.push(r.bill.id);
      const subtotal = r.bill.lines.reduce((a, l) => a + l.lineTotalCents, 0);
      expect({ subtotalCents: r.bill.subtotalCents, charges: r.bill.charges, totalCents: r.bill.totalCents }).toEqual(calculateBill(subtotal, rules));
    }

    const windows = days.map((d) => ({ branchId: id, timeZone: s.branch.timezone, ...d }));
    const revenue = await getRevenueByBranchDay(windows);
    const charges = await getChargeTotalsByBranch(windows);
    const seen: number[] = [];
    let total = 0;
    for (const d of days) {
      const paid = await listPaidBills(id, d.from, d.to);
      seen.push(...paid.map((b) => b.id));
      const summary = summarizeBills(paid);
      total += summary.totalCents;
      const row = revenue.find((x) => x.day === d.day)!;
      expect({ bills: row.bills, subtotalCents: row.subtotalCents, totalCents: row.totalCents }).toEqual({ bills: summary.bills, subtotalCents: summary.subtotalCents, totalCents: summary.totalCents });
      expect(summary.subtotalCents + summary.charges.reduce((a, c) => a + c.amountCents, 0)).toBe(summary.totalCents);
      expect(summary.methods.reduce((a, m) => a + m.totalCents, 0)).toBe(summary.totalCents);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([...paidIds].sort((a, b) => a - b));
    expect(charges.reduce((a, c) => a + c.amountCents, 0)).toBe(total - revenue.reduce((a, r) => a + r.subtotalCents, 0));
  });
});
