import { and, eq, gte, or } from "drizzle-orm";
import { z } from "zod";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { dbId, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { createRateLimiter } from "@/lib/rate-limit";
import { getTable, getTableByToken } from "@/modules/branch-tables";
import { getBranchMenu } from "@/modules/hq-menu";
import {
  addCartLine,
  addLineInput,
  CartFullError,
  getCart,
  getOrderingSessionByToken,
  ItemUnavailableError,
  listOrders,
  SessionClosedError,
  changeCartLineQuantity,
  setCartLineQuantity,
  seenPricesInput,
  submitCart,
  type Cart,
} from "./cart";
import type {
  GuestAddResult,
  GuestAvailability,
  GuestCart,
  GuestCategory,
  GuestFailure,
  GuestOrder,
  GuestRequestResult,
  GuestState,
  GuestSetQuantityResult,
  GuestSubmitResult,
} from "./guest-types";
import { menuShape, SERVICE_KINDS } from "./guest-types";
import { listGuestRequests, setServiceRequest } from "./requests";
import { tableSessions } from "./schema";

// 食客扫码点单的服务端入口（M4.4）。每个入口都：校验 token 格式 → 限流 → 用 token 重新解析出开着的会话 → 再做事。
// 绝不接受客户端传来的 sessionId。

const TOKEN = /^[A-Za-z0-9_-]{8,64}$/;

// 限流（进程内存，尽力而为，见 lib/rate-limit.ts）。
// 按 IP 的上限定得宽：餐厅里所有食客共用一个 WiFi 出口 IP，每台手机每分钟轮询约 15 次，限严了会误伤整个餐厅。
// 读按 400 台手机、一桌 24 台算；写按客满时一起加菜算。真正起作用的是按 token：拿到一个 token 的人刷不到别桌。
const limits = {
  read: { ip: createRateLimiter({ limit: 6000, windowMs: 60_000 }), token: createRateLimiter({ limit: 360, windowMs: 60_000 }) },
  write: { ip: createRateLimiter({ limit: 1500, windowMs: 60_000 }), token: createRateLimiter({ limit: 200, windowMs: 60_000 }) },
  // 叫服务员单独限得紧：取消再叫会让员工那边重新响一声。
  service: { ip: createRateLimiter({ limit: 60, windowMs: 60_000 }), token: createRateLimiter({ limit: 10, windowMs: 60_000 }) },
};

export type GuestLimitKind = keyof typeof limits;

/** 记一次并判断是否放行。取不到 IP 时只按 token 限流。 */
export function guestLimit(kind: GuestLimitKind, token: string, ip: string | undefined): { ok: true } | { ok: false; retryAfterSeconds: number } {
  // 先按 IP：被挡下的请求不再往 token 那张表里记，拿随机桌码刷的人挤不掉真实桌子的计数。
  let hit = ip ? limits[kind].ip(`${kind}:${ip}`) : null;
  if (!hit || hit.ok) hit = limits[kind].token(`${kind}:${token}`);
  return hit.ok ? { ok: true } : { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(hit.retryAfterMs / 1000)) };
}

export const isGuestToken = (token: unknown): token is string => typeof token === "string" && TOKEN.test(token);

/** 食客菜单：本店上架的菜（估清的保留，界面标灰）。只带食客要看的字段。 */
export async function getGuestMenu(branchId: number): Promise<GuestCategory[]> {
  const menu = await getBranchMenu(branchId, { forGuests: true });
  return menu.map((c) => ({
    id: c.id,
    name: c.name,
    items: c.items.map((i) => ({
      id: i.id,
      name: i.name,
      description: i.description,
      imageUrl: i.imageUrl,
      priceCents: i.effectivePriceCents,
      soldOut: i.soldOut,
      optionGroups: i.optionGroups,
      spiceLevel: i.spiceLevel,
      tags: i.tags,
      allergens: i.allergens,
    })),
  }));
}

const toGuestCart = ({ version, lines, subtotalCents }: Cart): GuestCart => ({ version, lines, subtotalCents });

// 份数和金额都按退菜之后的算（D34）；退掉的份数另给，客人页面显示「已取消」。原因和谁退的不给客人。
const toGuestOrders = (orders: Awaited<ReturnType<typeof listOrders>>): GuestOrder[] =>
  orders.map((o) => ({
    seq: o.seq,
    createdAt: o.createdAt.getTime(),
    status: o.lines.every((l) => l.remaining === 0) ? "cancelled" : o.status,
    subtotalCents: o.remainingSubtotalCents,
    lines: o.lines.map((l) => ({
      name: l.name,
      options: l.options,
      quantity: l.remaining,
      cancelled: l.cancelled,
      lineTotalCents: l.unitPriceCents * l.remaining,
      note: l.note,
      served: l.servedAt !== null,
    })),
  }));

/** 轮询用：购物车 + 已点 + 每道菜的售罄情况，一次读齐。 */
export async function getGuestState(sessionId: number, branchId: number): Promise<GuestState> {
  const loading = getBranchMenu(branchId, { forGuests: true });
  const [cart, orders, menu, requests] = await Promise.all([getCart(sessionId, loading), listOrders(sessionId), loading, listGuestRequests(sessionId)]);
  const availability: GuestAvailability = menu.flatMap((c) => c.items.map((i): [number, 0 | 1, number] => [i.id, i.soldOut ? 1 : 0, i.effectivePriceCents]));
  return { cart: toGuestCart(cart), orders: toGuestOrders(orders), availability, requests, menu: menuShape(menu) };
}

type Ctx = { sessionId: number; branchId: number };

/**
 * 公开入口的统一外壳：格式 → 限流 → token 重新解析会话 → 执行；桌已关台 / 入参不合规翻译成失败结果。
 * 未知的错误原样抛出（交给日志）；token 无效和桌没开台对外都是 closed，不泄露哪些 token 存在。
 * sessionKey：页面打开时那一拨客人的会话凭据。桌上换了一拨客人后对不上，旧页面按 closed 处理，不会动新客人的购物车。
 */
export async function withGuestSession<T>(
  token: unknown,
  ip: string | undefined,
  kind: GuestLimitKind,
  run: (ctx: Ctx) => Promise<T>,
  sessionKey?: string,
): Promise<T | GuestFailure> {
  if (!isGuestToken(token)) return { ok: false, reason: "closed" };
  const limited = guestLimit(kind, token, ip);
  if (!limited.ok) return { ok: false, reason: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds };
  const found = await getOrderingSessionByToken(token);
  if (!found || (sessionKey !== undefined && sessionKey !== found.session.guestKey)) return { ok: false, reason: "closed" };
  try {
    return await run({ sessionId: found.session.id, branchId: found.session.branchId });
  } catch (e) {
    if (e instanceof SessionClosedError) return { ok: false, reason: "closed" };
    if (e instanceof z.ZodError) return { ok: false, reason: "invalid" };
    throw e;
  }
}

export const guestAddLine = (token: unknown, ip: string | undefined, raw: unknown, sessionKey?: string): Promise<GuestAddResult> =>
  withGuestSession<GuestAddResult>(token, ip, "write", async ({ sessionId }) => {
    const input = addLineInput.parse(raw);
    try {
      return { ok: true, cart: toGuestCart(await addCartLine(sessionId, input)) };
    } catch (e) {
      if (e instanceof ItemUnavailableError) return { ok: false, reason: "unavailable", why: e.reason };
      if (e instanceof CartFullError) return { ok: false, reason: "cart_full" };
      throw e;
    }
  }, sessionKey);

export const guestSetQuantity = (token: unknown, ip: string | undefined, lineId: unknown, quantity: unknown, sessionKey?: string): Promise<GuestSetQuantityResult> =>
  withGuestSession<GuestSetQuantityResult>(token, ip, "write", async ({ sessionId }) => {
    const id = dbId.parse(lineId);
    return { ok: true, cart: toGuestCart(await setCartLineQuantity(sessionId, id, z.int().min(0).max(20).parse(quantity))) };
  }, sessionKey);

/** 增减数量（+1 / -1）：同桌多人同时点「+」都会累加。changeKey 保证网络重试只算一次。 */
export const guestChangeQuantity = (
  token: unknown,
  ip: string | undefined,
  lineId: unknown,
  delta: unknown,
  changeKey: unknown,
  sessionKey?: string,
): Promise<GuestSetQuantityResult> =>
  withGuestSession<GuestSetQuantityResult>(token, ip, "write", async ({ sessionId }) => {
    const id = dbId.parse(lineId);
    const d = z.int().min(-20).max(20).parse(delta);
    const key = textInput().min(8).max(64).parse(changeKey);
    return { ok: true, cart: toGuestCart(await changeCartLineQuantity(sessionId, id, d, key)) };
  }, sessionKey);

export const guestSubmit = (token: unknown, ip: string | undefined, raw: unknown, sessionKey?: string): Promise<GuestSubmitResult> =>
  withGuestSession<GuestSubmitResult>(token, ip, "write", async ({ sessionId }) => {
    const input = z.object({ expectedVersion: z.int().min(0), idempotencyKey: textInput().min(8).max(64), seenPrices: seenPricesInput.optional() }).parse(raw);
    const r = await submitCart(sessionId, input);
    const cart = toGuestCart(r.cart);
    if (r.ok) return { ok: true, seq: r.seq, replayed: r.replayed, cart, orders: toGuestOrders(await listOrders(sessionId)) };
    if (r.reason === "unavailable") return { ok: false, reason: "lines_unavailable", lineIds: r.lineIds, cart };
    return { ok: false, reason: r.reason, cart };
  }, sessionKey);

const serviceInput = z.object({ kind: z.enum(SERVICE_KINDS), on: z.boolean(), clientId: textInput().min(8).max(64), seq: z.int32().positive() });

/** 叫服务员 / 撤回（D31）。同一种请求没处理前重复点只算一次；晚到的旧请求按序号忽略，回的仍是当前状态。 */
export const guestRequest = (token: unknown, ip: string | undefined, raw: unknown, sessionKey?: string): Promise<GuestRequestResult> =>
  withGuestSession<GuestRequestResult>(token, ip, "service", async ({ sessionId }) => {
    const { kind, on, clientId, seq } = serviceInput.parse(raw);
    await setServiceRequest(sessionId, kind, on, { clientId, seq });
    return { ok: true, requests: await listGuestRequests(sessionId) };
  }, sessionKey);

/** 轮询接口：返回开着的会话的整体状态；桌已关台 / token 失效返回 closed。 */
export const guestPoll = (token: unknown, ip: string | undefined, sessionKey?: string): Promise<{ ok: true; state: GuestState } | GuestFailure> =>
  withGuestSession(token, ip, "read", async ({ sessionId, branchId }) => ({ ok: true as const, state: await getGuestState(sessionId, branchId) }), sessionKey);

/** 结束页能看多久。 */
const VISIT_SHOWN_MS = 12 * 60 * 60 * 1000;

/**
 * 旧页面问「我这一餐怎么了」：要同时拿得出桌上的码和那一拨客人的会话凭据（随机 uuid，本身就是凭证），且是同一家门店。
 * 已结束（关台不超过 12 小时）→ 会话，给结束页查实收；还开着但换到了别的桌（D41）→ 只给新桌号，绝不给新桌的 token。
 * 对不上、或还开着且就在这张桌，一律 null。
 */
export async function getEndedVisit(token: unknown, sessionKey: unknown, now = new Date()) {
  const key = z.uuid().safeParse(sessionKey);
  if (!isGuestToken(token) || !key.success) return null;
  const table = await getTableByToken(token);
  if (!table) return null;
  const [row] = await db
    .select({ sessionId: tableSessions.id, tableId: tableSessions.tableId, status: tableSessions.status })
    .from(tableSessions)
    .where(
      and(
        eq(tableSessions.brandId, CURRENT_BRAND_ID),
        eq(tableSessions.branchId, table.branchId),
        eq(tableSessions.guestKey, key.data),
        // guest_key 没有索引：先收窄到还开着的和刚关的（各有索引），不扫这家店的全部历史。
        or(eq(tableSessions.status, "open"), gte(tableSessions.closedAt, new Date(now.getTime() - VISIT_SHOWN_MS))),
      ),
    );
  if (!row) return null;
  if (row.status === "open") {
    const moved = row.tableId === table.id ? null : await getTable(table.branchId, row.tableId);
    return moved ? { movedTo: moved.code } : null;
  }
  return { sessionId: row.sessionId, branchId: table.branchId };
}
