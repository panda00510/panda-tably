import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { LocalizedText } from "@/i18n/localized-text";
import { dbId, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isUniqueViolation } from "@/lib/db/errors";
import { getTableByToken, type Executor } from "@/modules/branch-tables";
import { getBranchMenu, getItem, priceSelection, type BranchMenuItem } from "@/modules/hq-menu";
import { NOTE_MAX } from "./guest-types";
import { withCancellations } from "./lines";
import { cartChanges, cartLines, orderBatches, orderLines, tableSessions, type OptionSelection, type OrderedOption } from "./schema";

// 共享购物车 + 下单批次（M4.3）。同桌所有人共用一个购物车，挂在开着的会话下。
// 防覆盖：按行增减，不整车覆盖；会话上的 cart_version 每次改动 +1，提交时对不上就退回最新购物车让食客再确认。
// 防重复下单：同一会话的改动和提交都先锁会话行串行执行；提交还带幂等键。
// 价格只在服务端按当时的菜单算，不信任前端。

export const MAX_CART_LINES = 50;

export const idempotencyKey = textInput().trim().min(8).max(64);

/** 手写的备注：换行、连续空白压成一个空格；只有空白等于没写。 */
export const noteInput = (max: number) =>
  textInput()
    .transform((v) => v.replace(/\s+/g, " ").trim() || null)
    .refine((v) => v === null || v.length <= max)
    .nullable()
    .default(null);

export const addLineInput = z.object({
  itemId: dbId,
  options: z.record(z.string().max(32), z.array(z.string().max(32)).max(30)).refine((o) => Object.keys(o).length <= 30).default({}),
  quantity: z.int().min(1).max(20).default(1),
  // 给厨房的备注（D31）。
  note: noteInput(NOTE_MAX),
  clientKey: idempotencyKey,
});

/** 会话不存在、不是这家店的，或已经关台：不能再点单。 */
export class SessionClosedError extends Error {
  constructor(id: number) {
    super(`Table session ${id} is not open for ordering`);
  }
}
/** 这道菜现在点不了：已下架、售罄、归档，或选项不合规则。 */
export class ItemUnavailableError extends Error {
  constructor(
    readonly itemId: number,
    readonly reason: "unavailable" | "soldOut" | "badOptions",
  ) {
    super(`Item ${itemId} cannot be ordered (${reason})`);
  }
}
export class CartFullError extends Error {
  constructor() {
    super(`Cart already has ${MAX_CART_LINES} lines`);
  }
}

export type CartLineView = {
  id: number;
  itemId: number;
  name: LocalizedText;
  options: OrderedOption[];
  quantity: number;
  note: string | null;
  /** 现在的单价（含选项加价）；点不了时为 null。 */
  unitPriceCents: number | null;
  /** 点不了的原因；null 表示可以下单。售罄后行不会被自动删掉，由食客自己决定删还是等。 */
  problem: ItemUnavailableError["reason"] | null;
};
export type Cart = { sessionId: number; version: number; lines: CartLineView[]; subtotalCents: number };

type MenuIndex = Map<number, BranchMenuItem>;

const indexMenu = (menu: Awaited<ReturnType<typeof getBranchMenu>>): MenuIndex => new Map(menu.flatMap((c) => c.items.map((i) => [i.id, i] as const)));

export async function menuIndex(branchId: number, exec?: Executor): Promise<MenuIndex> {
  return indexMenu(await getBranchMenu(branchId, { forGuests: true }, exec));
}

/** 用当前菜单给一行定价；点不了返回原因。 */
export function priceLine(menu: MenuIndex, itemId: number, selected: OptionSelection) {
  const item = menu.get(itemId);
  if (!item) return { problem: "unavailable" as const, item: null };
  const picked = priceSelection(item.optionGroups, selected);
  if (!picked.ok) return { problem: "badOptions" as const, item };
  if (item.soldOut) return { problem: "soldOut" as const, item };
  return { problem: null, item, unitPriceCents: item.effectivePriceCents + picked.deltaCents };
}

function describeOptions(item: BranchMenuItem | null, selected: OptionSelection): OrderedOption[] {
  if (!item) return [];
  return item.optionGroups.flatMap((g) =>
    (selected[g.id] ?? []).flatMap((id) => {
      const o = g.options.find((x) => x.id === id);
      return o ? [{ group: g.name, option: o.name, priceDeltaCents: o.priceDeltaCents }] : [];
    }),
  );
}

type PricedLine = { itemId: number; item: BranchMenuItem; options: OptionSelection; quantity: number; note: string | null; unitPriceCents: number };

/**
 * 写一个下单批次和它的行（价格、菜名做快照）。客人提交和员工代点（D35）共用；调用方已锁住会话行、校验过每一行。
 */
export async function insertBatch(tx: Executor, session: { id: number; branchId: number }, key: string, priced: PricedLine[], placedBy: number | null = null) {
  const lines = priced.map((p) => ({
    itemId: p.itemId,
    name: p.item.name,
    options: describeOptions(p.item, p.options),
    unitPriceCents: p.unitPriceCents,
    quantity: p.quantity,
    lineTotalCents: p.unitPriceCents * p.quantity,
    note: p.note,
  }));
  const [nextSeq] = await tx
    .select({ next: sql<number>`coalesce(max(${orderBatches.seq}), 0)::int + 1` })
    .from(orderBatches)
    .where(eq(orderBatches.sessionId, session.id));
  const [batch] = await tx
    .insert(orderBatches)
    .values({
      brandId: CURRENT_BRAND_ID,
      branchId: session.branchId,
      sessionId: session.id,
      seq: nextSeq!.next,
      idempotencyKey: key,
      subtotalCents: lines.reduce((s, l) => s + l.lineTotalCents, 0),
      placedBy,
    })
    .returning();
  await tx.insert(orderLines).values(lines.map((l) => ({ ...l, brandId: CURRENT_BRAND_ID, batchId: batch!.id })));
  return batch!;
}

/** 开着的会话（锁住）。改购物车、提交都先拿这把锁，同一桌的操作因此串行。 */
export async function lockOpenSession(tx: Executor, sessionId: number) {
  const [row] = await tx
    .select()
    .from(tableSessions)
    .where(and(eq(tableSessions.brandId, CURRENT_BRAND_ID), eq(tableSessions.id, sessionId)))
    .for("update");
  if (!row || row.status !== "open") throw new SessionClosedError(sessionId);
  return row;
}

async function bumpVersion(tx: Executor, sessionId: number) {
  await tx
    .update(tableSessions)
    .set({ cartVersion: sql`${tableSessions.cartVersion} + 1` })
    .where(eq(tableSessions.id, sessionId));
}

/** 扫码进来：按桌上二维码找开着的会话。桌没开台、已关台、码已失效都返回 null（食客页提示「请找服务员开台」）。 */
export async function getOrderingSessionByToken(token: string) {
  const table = await getTableByToken(token);
  if (!table) return null;
  const session = await getOpenSession(table.id);
  return session ? { session, table } : null;
}

/** 这张桌开着（用餐中）的会话；没有返回 null。 */
export async function getOpenSession(tableId: number) {
  const [row] = await db
    .select()
    .from(tableSessions)
    .where(and(eq(tableSessions.brandId, CURRENT_BRAND_ID), eq(tableSessions.tableId, tableId), eq(tableSessions.status, "open")));
  return row ?? null;
}

/**
 * 读购物车：每行按当前菜单定价并标出点不了的原因。小计只算能下单的行。
 * loaded：调用方已经在读本店的食客菜单时传进来（轮询），不再读第二遍。
 */
export async function getCart(sessionId: number, loaded?: ReturnType<typeof getBranchMenu>): Promise<Cart> {
  const [session] = await db
    .select()
    .from(tableSessions)
    .where(and(eq(tableSessions.brandId, CURRENT_BRAND_ID), eq(tableSessions.id, sessionId)));
  if (!session) throw new SessionClosedError(sessionId);
  const [rows, menu] = await Promise.all([
    db.select().from(cartLines).where(eq(cartLines.sessionId, sessionId)).orderBy(asc(cartLines.id)),
    loaded ? loaded.then(indexMenu) : menuIndex(session.branchId),
  ]);
  // 不在本店菜单上的菜（下架、归档）也要显示菜名，食客才知道删哪一行。
  const missing = [...new Set(rows.filter((r) => !menu.has(r.itemId)).map((r) => r.itemId))];
  const names = new Map((await Promise.all(missing.map(getItem))).flatMap((i) => (i ? [[i.id, i.name] as const] : [])));
  const lines = rows.map((r): CartLineView => {
    const priced = priceLine(menu, r.itemId, r.options);
    return {
      id: r.id,
      itemId: r.itemId,
      name: priced.item?.name ?? names.get(r.itemId) ?? {},
      options: describeOptions(priced.item, r.options),
      quantity: r.quantity,
      note: r.note,
      unitPriceCents: priced.problem ? null : priced.unitPriceCents!,
      problem: priced.problem,
    };
  });
  const subtotalCents = lines.reduce((sum, l) => sum + (l.unitPriceCents ?? 0) * l.quantity, 0);
  return { sessionId, version: session.cartVersion, lines, subtotalCents };
}

/**
 * 加一行。加的那一刻就校验：菜在本店菜单上、没售罄、选项合规则。
 * 幂等：同一个 clientKey 只算一次（记在 cart_changes），那一行后来发送或删掉了也一样；重试直接返回当前购物车。
 */
export async function addCartLine(sessionId: number, input: z.input<typeof addLineInput>): Promise<Cart> {
  const data = addLineInput.parse(input);
  try {
    await db.transaction(async (tx) => {
      const session = await lockOpenSession(tx, sessionId);
      // 先记下 clientKey 再校验：这一行可能早就加上、随后被发送或删掉了，重试不能再放回购物车，也不能报「已满」「售罄」。
      // 校验不通过时事务回滚，这条记录也一起撤掉。
      const fresh = await tx.insert(cartChanges).values({ sessionId, changeKey: data.clientKey }).onConflictDoNothing().returning({ key: cartChanges.changeKey });
      if (fresh.length === 0) return;
      const priced = priceLine(await menuIndex(session.branchId, tx), data.itemId, data.options);
      if (priced.problem) throw new ItemUnavailableError(data.itemId, priced.problem);
      const [counted] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(cartLines)
        .where(eq(cartLines.sessionId, sessionId));
      if (counted!.count >= MAX_CART_LINES) throw new CartFullError();
      await tx.insert(cartLines).values({
        brandId: CURRENT_BRAND_ID,
        sessionId,
        itemId: data.itemId,
        options: data.options,
        quantity: data.quantity,
        note: data.note,
        clientKey: data.clientKey,
      });
      await bumpVersion(tx, sessionId);
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // 同一 clientKey 已经加过：当成功处理
  }
  return getCart(sessionId);
}

/** 改数量（0 = 删除）。设成目标值而不是 +1/-1，重试和乱序到达都不会算错；行已被别人删掉时什么也不做。 */
export async function setCartLineQuantity(sessionId: number, lineId: number, quantity: number): Promise<Cart> {
  const qty = z.int().min(0).max(20).parse(quantity);
  await db.transaction(async (tx) => {
    await lockOpenSession(tx, sessionId);
    const where = and(eq(cartLines.sessionId, sessionId), eq(cartLines.id, lineId));
    const changed =
      qty === 0
        ? await tx.delete(cartLines).where(where).returning({ id: cartLines.id })
        : await tx.update(cartLines).set({ quantity: qty }).where(where).returning({ id: cartLines.id });
    if (changed.length > 0) await bumpVersion(tx, sessionId);
  });
  return getCart(sessionId);
}

/**
 * 按增量改数量（+1 / -1）：同桌两部手机同时给同一行点「+」，两次都算上（1 → 3），不会互相覆盖。
 * 结果夹在 0–20 之间，减到 0 即删除；行已被别人删掉时什么也不做。
 * 增量不是幂等的，所以每次带 changeKey：同一个 key 重试只生效一次。
 */
export async function changeCartLineQuantity(sessionId: number, lineId: number, delta: number, changeKey: string): Promise<Cart> {
  const d = z.int().min(-20).max(20).refine((v) => v !== 0).parse(delta);
  const key = idempotencyKey.parse(changeKey);
  await db.transaction(async (tx) => {
    await lockOpenSession(tx, sessionId);
    const fresh = await tx.insert(cartChanges).values({ sessionId, changeKey: key }).onConflictDoNothing().returning({ key: cartChanges.changeKey });
    if (fresh.length === 0) return; // 这次增减已经执行过（重试）
    const where = and(eq(cartLines.sessionId, sessionId), eq(cartLines.id, lineId));
    const [line] = await tx.select({ quantity: cartLines.quantity }).from(cartLines).where(where);
    if (!line) return;
    const next = Math.min(20, line.quantity + d);
    if (next <= 0) await tx.delete(cartLines).where(where);
    else if (next !== line.quantity) await tx.update(cartLines).set({ quantity: next }).where(where);
    else return;
    await bumpVersion(tx, sessionId);
  });
  return getCart(sessionId);
}

export type SubmitResult =
  | { ok: true; batchId: number; seq: number; replayed: boolean; cart: Cart }
  /** 购物车在你看到之后被同桌改过：看最新的再确认。 */
  | { ok: false; reason: "stale"; cart: Cart }
  | { ok: false; reason: "empty"; cart: Cart }
  /** 有行点不了（售罄等）：列出这些行，让食客删掉或等一等，不替他自动删。 */
  | { ok: false; reason: "unavailable"; lineIds: number[]; cart: Cart }
  /** 有行的单价和食客看到的不一样（D39）：没下单，看过新价再确认。 */
  | { ok: false; reason: "price_changed"; cart: Cart };

/** 食客看到的单价：[购物车行 id, 分]。 */
export const seenPricesInput = z.array(z.tuple([dbId, z.int().min(0)])).max(MAX_CART_LINES);

/**
 * 提交购物车 → 一个下单批次。整个过程锁住会话行：
 * - 两部手机同时提交：先到的生成批次并清空购物车、版本 +1；后到的版本对不上，拿到 stale。恰好一个批次。
 * - 同一次提交重试（同一幂等键）：返回已生成的那一批（replayed），不会再下一次。
 * - 提交时用当时的菜单重新校验每一行并定价，结果存成多语言快照。
 * - 带了 seenPrices 时，单价和食客看到的对不上就不下单（D39）。只用来比较，收多少钱仍然只看菜单。
 */
export async function submitCart(sessionId: number, input: { expectedVersion: number; idempotencyKey: string; seenPrices?: [lineId: number, unitPriceCents: number][] }): Promise<SubmitResult> {
  const key = idempotencyKey.parse(input.idempotencyKey);
  const expectedVersion = z.int().min(0).parse(input.expectedVersion);
  const seen = new Map(seenPricesInput.parse(input.seenPrices ?? []));
  const result = await db.transaction(async (tx) => {
    const session = await lockOpenSession(tx, sessionId);
    const [prior] = await tx
      .select()
      .from(orderBatches)
      .where(and(eq(orderBatches.sessionId, sessionId), eq(orderBatches.idempotencyKey, key)));
    if (prior) return { ok: true as const, batchId: prior.id, seq: prior.seq, replayed: true };
    if (session.cartVersion !== expectedVersion) return { ok: false as const, reason: "stale" as const };

    const rows = await tx.select().from(cartLines).where(eq(cartLines.sessionId, sessionId)).orderBy(asc(cartLines.id));
    if (rows.length === 0) return { ok: false as const, reason: "empty" as const };
    const menu = await menuIndex(session.branchId, tx);
    const priced = rows.map((r) => ({ row: r, ...priceLine(menu, r.itemId, r.options) }));
    const bad = priced.filter((p) => p.problem).map((p) => p.row.id);
    if (bad.length > 0) return { ok: false as const, reason: "unavailable" as const, lineIds: bad };
    if (priced.some((p) => (seen.get(p.row.id) ?? p.unitPriceCents) !== p.unitPriceCents)) return { ok: false as const, reason: "price_changed" as const };

    const batch = await insertBatch(
      tx,
      session,
      key,
      priced.map((p) => ({ ...p.row, item: p.item!, unitPriceCents: p.unitPriceCents! })),
    );
    await tx.delete(cartLines).where(inArray(cartLines.id, rows.map((r) => r.id)));
    await bumpVersion(tx, sessionId);
    return { ok: true as const, batchId: batch.id, seq: batch.seq, replayed: false };
  });
  return { ...result, cart: await getCart(sessionId) };
}

/**
 * 一个会话下过的所有批次和行（快照），按下单先后排。给食客「已点」列表、员工桌台面板和账单用。
 * 行的 quantity 是下单时点的份数；算钱和显示用 remaining（退菜之后剩几份），批次的 remainingSubtotalCents 同理。
 */
export async function listOrders(sessionId: number, exec: Executor = db) {
  const batches = await exec
    .select()
    .from(orderBatches)
    .where(and(eq(orderBatches.brandId, CURRENT_BRAND_ID), eq(orderBatches.sessionId, sessionId)))
    .orderBy(asc(orderBatches.seq));
  if (batches.length === 0) return [];
  const rows = await exec
    .select()
    .from(orderLines)
    .where(inArray(orderLines.batchId, batches.map((b) => b.id)))
    .orderBy(asc(orderLines.id));
  const lines = await withCancellations(rows, exec);
  return batches.map((b) => {
    const own = lines.filter((l) => l.batchId === b.id);
    return { ...b, lines: own, remainingSubtotalCents: own.reduce((n, l) => n + l.unitPriceCents * l.remaining, 0) };
  });
}
