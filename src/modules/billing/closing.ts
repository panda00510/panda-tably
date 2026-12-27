import { and, asc, eq, gte, inArray, lt, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import type { Executor } from "@/modules/branch-tables";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { listLiveSessions, listOrders } from "@/modules/qr-ordering";
import { billMethodChanges, bills, PAYMENT_METHODS, unpaidClosures, type PaymentMethod } from "./schema";
import { calculateBill, MAX_SUBTOTAL_CENTS, type BillCharge } from "./tax";
import { getTaxRules, MissingTaxRulesError } from "./tax-rules";

/*
 * 日结（M8.3）用的读取和合计。时间段 [from, to) 是门店的一个营业日，由调用方按 getBusinessDays 给出。
 * 营业额和总部看板一个口径：已付账单按付款时刻归日（stats.ts），合计用整数分相加。
 */

export type PaidBill = typeof bills.$inferSelect;

export async function listPaidBills(branchId: number, from: Date, to: Date, exec: Executor = db): Promise<PaidBill[]> {
  return exec
    .select()
    .from(bills)
    .where(and(eq(bills.brandId, CURRENT_BRAND_ID), eq(bills.branchId, branchId), eq(bills.status, "paid"), gte(bills.paidAt, from), lt(bills.paidAt, to)))
    .orderBy(asc(bills.paidAt), asc(bills.id));
}

export async function listMethodChanges(billIds: number[], exec: Executor = db) {
  if (billIds.length === 0) return [];
  return exec
    .select()
    .from(billMethodChanges)
    .where(and(eq(billMethodChanges.brandId, CURRENT_BRAND_ID), inArray(billMethodChanges.billId, billIds)))
    .orderBy(asc(billMethodChanges.id));
}

const paid = alias(bills, "paid_bill");

/** 时间段内强制关掉、至今没收款的桌。关台后又收了款的（另一台平板上还开着结账面板）不算核销，钱在营业额里。 */
export async function listUnpaidClosures(branchId: number, from: Date, to: Date, exec: Executor = db) {
  return exec
    .select()
    .from(unpaidClosures)
    .where(
      and(
        eq(unpaidClosures.brandId, CURRENT_BRAND_ID),
        eq(unpaidClosures.branchId, branchId),
        gte(unpaidClosures.closedAt, from),
        lt(unpaidClosures.closedAt, to),
        notExists(exec.select({ one: sql`1` }).from(paid).where(and(eq(paid.sessionId, unpaidClosures.sessionId), eq(paid.status, "paid")))),
      ),
    )
    .orderBy(asc(unpaidClosures.closedAt), asc(unpaidClosures.id));
}

/** 这批会话里付过款或记了核销的那些；剩下的就是「应收 $0 就关了」的。 */
export async function settledSessionIds(sessionIds: number[], exec: Executor = db): Promise<Set<number>> {
  if (sessionIds.length === 0) return new Set();
  const paidOnes = await exec.select({ id: bills.sessionId }).from(bills).where(and(eq(bills.brandId, CURRENT_BRAND_ID), eq(bills.status, "paid"), inArray(bills.sessionId, sessionIds)));
  const writtenOff = await exec.select({ id: unpaidClosures.sessionId }).from(unpaidClosures).where(and(eq(unpaidClosures.brandId, CURRENT_BRAND_ID), inArray(unpaidClosures.sessionId, sessionIds)));
  return new Set([...paidOnes, ...writtenOff].map((r) => r.id));
}

export type OpenTab = { tableId: number; subtotalCents: number; totalCents: number | null };

/** 现在还开着、欠着钱的桌。含费用的应收按当前税费规则算；规则缺失、或超过账单金额上限时为 null。 */
export async function listOpenTabs(branchId: number, exec: Executor = db): Promise<OpenTab[]> {
  const rules = await getTaxRules(branchId, "dine_in", exec).catch((e) => {
    if (e instanceof MissingTaxRulesError) return null;
    throw e;
  });
  const out: OpenTab[] = [];
  // ponytail: 一桌查一次，用餐中的桌最多几十张。
  for (const s of await listLiveSessions(branchId, exec)) {
    if (s.status !== "open") continue;
    const subtotalCents = (await listOrders(s.id, exec)).reduce((n, b) => n + b.remainingSubtotalCents, 0);
    if (subtotalCents > 0) out.push({ tableId: s.tableId, subtotalCents, totalCents: rules && subtotalCents <= MAX_SUBTOTAL_CENTS ? calculateBill(subtotalCents, rules).totalCents : null });
  }
  return out;
}

export type TakingsSummary = {
  bills: number;
  subtotalCents: number;
  /** 各项费用按账单快照里的名字合计，按出现顺序。 */
  charges: { name: string; amountCents: number }[];
  totalCents: number;
  /** 平均每张账单；一张都没有时为 null。 */
  averageCents: number | null;
  methods: { method: PaymentMethod; bills: number; totalCents: number }[];
};

export function summarizeBills(rows: readonly { subtotalCents: number; charges: BillCharge[]; totalCents: number; paymentMethod: PaymentMethod | null }[]): TakingsSummary {
  const charges = new Map<string, number>();
  let subtotalCents = 0;
  let totalCents = 0;
  for (const b of rows) {
    subtotalCents += b.subtotalCents;
    totalCents += b.totalCents;
    for (const c of b.charges) charges.set(c.name, (charges.get(c.name) ?? 0) + c.amountCents);
  }
  return {
    bills: rows.length,
    subtotalCents,
    charges: [...charges].map(([name, amountCents]) => ({ name, amountCents })),
    totalCents,
    averageCents: rows.length ? Math.round(totalCents / rows.length) : null,
    methods: PAYMENT_METHODS.map((method) => {
      const of = rows.filter((b) => b.paymentMethod === method);
      return { method, bills: of.length, totalCents: of.reduce((n, b) => n + b.totalCents, 0) };
    }),
  };
}
