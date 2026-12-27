import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getTable, type Executor } from "@/modules/branch-tables";
import { currentBusinessDate, getBranch, getBusinessDays } from "@/modules/branches";
import { cancelInput, cancelOrderLine, closeSession, listOrders, lockSession, SessionStateError, type CancelActor, type CancelLineResult, type TableSession } from "@/modules/qr-ordering";
import { billMethodChanges, bills, PAYMENT_METHODS, unpaidClosures, type BillLine } from "./schema";
import { BillTooLargeError, calculateBill, MAX_SUBTOTAL_CENTS, type OrderType } from "./tax";
import { getTaxRules, MissingTaxRulesError } from "./tax-rules";

export type Bill = typeof bills.$inferSelect;

const inBranch = (branchId: number) => and(eq(bills.brandId, CURRENT_BRAND_ID), eq(bills.branchId, branchId));
const ofSession = (branchId: number, sessionId: number) => and(inBranch(branchId), eq(bills.sessionId, sessionId));

async function findBill(exec: Executor, branchId: number, sessionId: number): Promise<Bill | null> {
  const [row] = await exec.select().from(bills).where(ofSession(branchId, sessionId));
  return row ?? null;
}

/**
 * 按会话当前的全部下单批次重算并保存「未付」账单（调用方已锁住会话行，所以和食客提交、其他员工的生成 / 付款都串行）。
 * 价格全来自订单行快照，税费来自当前门店规则：缺规则抛 MissingTaxRulesError，不会出一张没税的账单。
 * 菜品金额超过单张账单上限抛 BillTooLargeError。
 * 已付的账单不会走到这里（调用方先判断）。
 */
async function saveOpenBill(tx: Executor, s: TableSession, orderType: OrderType): Promise<Bill> {
  // 事务只有一个连接：一条一条查（并发发在同一个连接上，pg 9 起不再支持）。
  const orders = await listOrders(s.id, tx);
  const rules = await getTaxRules(s.branchId, orderType, tx);
  const table = await getTable(s.branchId, s.tableId, tx);
  // 退掉的份数不算钱（D34）；整行退光的不上账单。
  const lines: BillLine[] = orders.flatMap((b) =>
    b.lines
      .filter((l) => l.remaining > 0)
      .map((l) => ({
        batchSeq: b.seq,
        name: l.name,
        options: l.options,
        unitPriceCents: l.unitPriceCents,
        quantity: l.remaining,
        lineTotalCents: l.unitPriceCents * l.remaining,
        note: l.note,
      })),
  );
  const subtotalCents = lines.reduce((n, l) => n + l.lineTotalCents, 0);
  if (subtotalCents > MAX_SUBTOTAL_CENTS) throw new BillTooLargeError();
  const totals = calculateBill(subtotalCents, rules);
  const values = {
    orderType,
    tableCode: table?.code ?? String(s.tableId),
    lines,
    subtotalCents: totals.subtotalCents,
    charges: totals.charges,
    totalCents: totals.totalCents,
  };
  const [row] = await tx
    .insert(bills)
    .values({ branchId: s.branchId, sessionId: s.id, ...values })
    .onConflictDoUpdate({ target: bills.sessionId, set: { ...values, updatedAt: new Date() }, setWhere: eq(bills.status, "open") })
    .returning();
  // 没返回行 = 冲突的那张已经是已付（setWhere 不成立）：按理调用方已排除，兜底取出原账单，绝不覆盖。
  return row ?? (await findBill(tx, s.branchId, s.id))!;
}

/**
 * 生成 / 刷新账单：一个会话只有一张（session_id 唯一）。
 * - 付款前每次调用都按当前所有批次重算，新加的菜会进来；多个员工同时点只会得到同一张账单（会话行锁串行 + 唯一索引兜底）。
 * - 已付的账单冻结，原样返回（即使会话已清台）。
 * - 会话已清台且没有账单 → SessionStateError；会话不在本店 → SessionNotFoundError；缺税费规则 → MissingTaxRulesError。
 * - orderType 默认沿用已有账单的类型，第一次生成默认堂食（本期扫码点单都是堂食，外带下单入口还没有）。
 */
export async function generateBill(branchId: number, sessionId: number, orderType?: OrderType): Promise<Bill> {
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, branchId, sessionId);
    const existing = await findBill(tx, branchId, sessionId);
    if (existing?.status === "paid") return existing;
    if (s.status === "cleared") throw new SessionStateError(s.id, s.status);
    return saveOpenBill(tx, s, orderType ?? existing?.orderType ?? "dine_in");
  });
}

/**
 * 退菜（D34）：写退菜记录，已经生成的未付账单在同一事务里重算。
 * 只有没结账、没关台的桌能退；和结账抢同一把会话行锁：先退则结账的合计对不上（stale），先结账则这里返回 closed。
 */
export async function cancelDish(branchId: number, sessionId: number, input: z.input<typeof cancelInput>, actor: CancelActor, now = new Date()): Promise<CancelLineResult> {
  return db.transaction(async (tx) => {
    const r = await cancelOrderLine(tx, branchId, sessionId, input, actor, now);
    if (!r.ok || r.replayed) return r;
    const bill = await findBill(tx, branchId, sessionId);
    // 税费规则被清空、或金额仍超过账单上限时退菜照样成立（账单下次打开会报错）；两种都是在任何写入之前抛的。
    if (bill?.status === "open")
      await saveOpenBill(tx, r.session, bill.orderType).catch((e) => {
        if (!(e instanceof MissingTaxRulesError || e instanceof BillTooLargeError)) throw e;
      });
    return r;
  });
}

/** 只读：某会话的账单，没有返回 null。限定本店。 */
export async function getBill(branchId: number, sessionId: number): Promise<Bill | null> {
  return findBill(db, branchId, sessionId);
}

export const payInput = z.object({
  method: z.enum(PAYMENT_METHODS),
  /** 员工在界面上看到的合计；对不上说明期间有新下单，返回 stale 让员工看过新账单再确认。不传则不校验。 */
  expectedTotalCents: z.int().min(0).optional(),
  paidBy: z.int().positive().nullable().default(null),
});

/** nothing_due：应收 $0（没点菜或全退了，D36），不产生已付账单，走不收款关台。 */
export type PayResult = { ok: true; bill: Bill; changed: boolean } | { ok: false; reason: "stale" | "nothing_due"; bill: Bill };

/**
 * 标记已付：重算账单 → 校验合计 → 冻结为已付 → 关台（会话 open → closed，释放占用），全在一个事务里。
 * - 先锁会话行：之后食客的提交会被拒（会话已关）或排在前面（我们就把它算进来），不会漏单。
 * - 多个员工同时点：恰好一个 changed = true，其余拿到同一张已付账单（changed = false，付款方式以先到者为准）。
 * - 合计对不上 expectedTotalCents → { ok: false, reason: "stale" }，账单已刷新、未付、会话仍开着。
 * - 应收 $0 → { ok: false, reason: "nothing_due" }（D36）：不记付款方式、不进营业额。
 * - 已付的账单重复调用幂等；会话已清台且没有账单 → SessionStateError。
 * 关台之后「预订标为已完成」不在这里（billing 不认识预订）：app 层的结账 action 随后调 completeReservationForSession，它本身幂等。
 */
export async function markBillPaid(branchId: number, sessionId: number, input: z.input<typeof payInput>, now = new Date()): Promise<PayResult> {
  const { method, expectedTotalCents, paidBy } = payInput.parse(input);
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, branchId, sessionId);
    const existing = await findBill(tx, branchId, sessionId);
    if (existing?.status === "paid") return { ok: true, bill: existing, changed: false };
    if (s.status === "cleared") throw new SessionStateError(s.id, s.status);
    const bill = await saveOpenBill(tx, s, existing?.orderType ?? "dine_in");
    if (expectedTotalCents !== undefined && expectedTotalCents !== bill.totalCents) return { ok: false, reason: "stale", bill };
    if (bill.totalCents === 0) return { ok: false, reason: "nothing_due", bill };
    const [paid] = await tx
      .update(bills)
      .set({ status: "paid", paymentMethod: method, paidAt: now, paidBy })
      .where(and(eq(bills.id, bill.id), eq(bills.status, "open")))
      .returning();
    await closeSession(branchId, sessionId, now, tx);
    return { ok: true, bill: paid!, changed: true };
  });
}

/**
 * 这个会话有没有「欠着钱」：剩下的菜金额大于 0、且没有已付账单。看板的普通「关台」据此拦截（老板的钱不能悄悄丢）。
 * 没点过菜的桌、菜全退了的桌不欠钱（D36）。
 */
export async function hasUnpaidOrders(branchId: number, sessionId: number, exec: Executor = db): Promise<boolean> {
  const orders = await listOrders(sessionId, exec);
  return orders.some((b) => b.branchId === branchId && b.remainingSubtotalCents > 0) && (await findBill(exec, branchId, sessionId))?.status !== "paid";
}

/**
 * 不结账关台。锁住会话行后再查一次有没有未付的单，和食客提交串行：查完到关台之间插不进新单。
 * 返回 false = 有未付的单，没有关。已经不在用餐的会话返回 true（重发、同事先关了都算关成，不会再记一笔核销）。
 * force = 经理强制关台：照关，欠着钱的话同一事务里记一笔核销（unpaid_closures）。
 * 会话不在本店抛 SessionNotFoundError。
 */
export async function closeWithoutPayment(
  branchId: number,
  sessionId: number,
  { force = false, closedBy = null as number | null, now = new Date() } = {},
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, branchId, sessionId);
    if (s.status !== "open") return true;
    const owed = await hasUnpaidOrders(branchId, sessionId, tx);
    if (!force && owed) return false;
    if (owed) await recordUnpaidClosure(tx, s, closedBy, now);
    await closeSession(branchId, sessionId, now, tx);
    return true;
  });
}

async function recordUnpaidClosure(tx: Executor, s: TableSession, closedBy: number | null, now: Date) {
  const subtotalCents = (await listOrders(s.id, tx)).reduce((n, b) => n + b.remainingSubtotalCents, 0);
  const bill = await findBill(tx, s.branchId, s.id);
  // 缺税费规则不挡关台：只记菜品金额。（缺规则是查询之后抛的 JS 错误，事务没有坏。）
  const rules = await getTaxRules(s.branchId, bill?.orderType ?? "dine_in", tx).catch((e) => {
    if (e instanceof MissingTaxRulesError) return null;
    throw e;
  });
  const table = await getTable(s.branchId, s.tableId, tx);
  await tx.insert(unpaidClosures).values({
    branchId: s.branchId,
    sessionId: s.id,
    tableCode: table?.code ?? String(s.tableId),
    closedAt: now,
    closedBy,
    // ponytail: 列是 int4，超过约 $2147 万只记到上限（不能让桌子关不掉）；要记准数得把列改成 bigint。
    subtotalCents: Math.min(subtotalCents, 2_147_483_647),
    totalCents: rules && subtotalCents <= MAX_SUBTOTAL_CENTS ? calculateBill(subtotalCents, rules).totalCents : null,
  });
}

export const correctionInput = z.object({
  /** 员工在画面上看到的当前方式：对不上说明刚被别人改过。 */
  from: z.enum(PAYMENT_METHODS),
  to: z.enum(PAYMENT_METHODS),
  requestKey: z.string().regex(/^[\w-]{8,64}$/),
});

/** not_today：付款不在门店当前营业日里；changed：刚被别人改过。 */
export type CorrectionResult = { ok: true; replayed: boolean } | { ok: false; reason: "not_found" | "not_today" | "changed" | "invalid" };

/**
 * 付款方式更正（D37）：只改方式，不碰金额；只限付款当个营业日内。每改一次追加一条记录（原方式、谁、何时）。
 * 锁账单行串行；同一个 requestKey 重试只记一步。权限（经理及以上）由调用方查。
 */
export async function correctPaymentMethod(
  branchId: number,
  billId: number,
  input: z.input<typeof correctionInput>,
  changedBy: number | null,
  now = new Date(),
): Promise<CorrectionResult> {
  const parsed = correctionInput.safeParse(input);
  if (!parsed.success || parsed.data.from === parsed.data.to) return { ok: false, reason: "invalid" };
  const { from, to, requestKey } = parsed.data;
  const branch = await getBranch(branchId);
  if (!branch) return { ok: false, reason: "not_found" };
  // 营业日在事务外算：事务里不另取连接，而且它只取决于营业时间。
  const date = await currentBusinessDate(branch, now);
  const today = (await getBusinessDays(branch, date, date))[0]!;

  return db.transaction(async (tx) => {
    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(inBranch(branchId), eq(bills.id, billId), eq(bills.status, "paid")))
      .for("update");
    if (!bill) return { ok: false, reason: "not_found" };
    const [prior] = await tx
      .select({ from: billMethodChanges.fromMethod, to: billMethodChanges.toMethod })
      .from(billMethodChanges)
      .where(and(eq(billMethodChanges.billId, billId), eq(billMethodChanges.requestKey, requestKey)));
    // 同一个 key 换了内容不是重试：当成「已被改过」，不能回成功让页面以为改成了新的方式。
    if (prior) return prior.from === from && prior.to === to ? { ok: true, replayed: true } : { ok: false, reason: "changed" };
    if (bill.paidAt! < today.from || bill.paidAt! >= today.to) return { ok: false, reason: "not_today" };
    if (bill.paymentMethod !== from) return { ok: false, reason: "changed" };
    await tx.insert(billMethodChanges).values({ brandId: CURRENT_BRAND_ID, billId, fromMethod: from, toMethod: to, changedBy, changedAt: now, requestKey });
    await tx.update(bills).set({ paymentMethod: to, updatedAt: now }).where(eq(bills.id, billId));
    return { ok: true, replayed: false };
  });
}
