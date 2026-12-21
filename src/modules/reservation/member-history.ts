import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getPaidTotalsBySessions } from "@/modules/billing";
import { reservations, type ReservationStatus } from "./schema";

/*
 * 会员的到店记录（M5.1）。会员表只存身份；到店 / no-show / 取消全部由预订现算、实收来自账单（ARCHITECTURE 第 29 节）。
 * 预订和会员按 (brand_id, 手机号 E.164) 对应。这里只读，不改预订。
 */

export type VisitStats = {
  /** 全部预订数（含取消、no-show）。 */
  bookings: number;
  /** 到店次数（seated + completed）。 */
  arrivals: number;
  noShows: number;
  cancelled: number;
  /** 还没开始的已确认预订。 */
  upcoming: number;
  /** 最近一次到店的预订开始时间。 */
  lastVisitAt: Date | null;
  /** 到过几家不同的门店。 */
  branchesVisited: number;
};

const EMPTY: VisitStats = { bookings: 0, arrivals: 0, noShows: 0, cancelled: 0, upcoming: 0, lastVisitAt: null, branchesVisited: 0 };

/** 「到店」= 已入座或已用餐结束。no-show / 取消 / 未开始的不算。 */
const arrived = sql`${reservations.status} IN ('seated', 'completed')`;

/** 一批手机号的统计，一条 GROUP BY 查完。没有预订的号码也会有一项（全 0）。 */
export async function getReservationStatsByPhones(phones: string[], now = new Date()): Promise<Map<string, VisitStats>> {
  const out = new Map(phones.map((p) => [p, EMPTY]));
  if (phones.length === 0) return out;
  const rows = await db
    .select({
      phone: reservations.phone,
      bookings: sql<number>`count(*)::int`,
      arrivals: sql<number>`(count(*) FILTER (WHERE ${arrived}))::int`,
      noShows: sql<number>`(count(*) FILTER (WHERE ${reservations.status} = 'no_show'))::int`,
      cancelled: sql<number>`(count(*) FILTER (WHERE ${reservations.status} = 'cancelled'))::int`,
      upcoming: sql<number>`(count(*) FILTER (WHERE ${reservations.status} = 'confirmed' AND ${reservations.startAt} > ${now.toISOString()}::timestamptz))::int`,
      lastVisitAt: sql<Date | null>`max(${reservations.startAt}) FILTER (WHERE ${arrived})`.mapWith(reservations.startAt),
      branchesVisited: sql<number>`(count(DISTINCT ${reservations.branchId}) FILTER (WHERE ${arrived}))::int`,
    })
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), inArray(reservations.phone, phones)))
    .groupBy(reservations.phone);
  for (const r of rows) out.set(r.phone, r);
  return out;
}

export type MemberVisit = {
  id: number;
  branchId: number;
  startAt: Date;
  partySize: number;
  status: ReservationStatus;
  /**
   * 这次用餐的**实收**（已付账单的合计，分，含服务费和消费税），来自账单（billing）。
   * null = 没有已付账单：没入座过，或入座了但还没结账 / 免单关台。
   */
  paidCents: number | null;
};

export type MemberHistory = {
  stats: VisitStats;
  /** 最近的预订，新的在前，最多 limit 条。 */
  visits: MemberVisit[];
  /** 还有更早的预订没列出来。 */
  hasMore: boolean;
  /** 列出的这些预订的实收合计；hasMore 时只是这些的合计，不是终身消费。 */
  paidCents: number;
};

export const HISTORY_LIMIT = 50;

/**
 * 一个会员（手机号）跨店的预订记录和统计，给总部会员详情页用。
 * 金额是实收：按列出的预订所挂的会话，一次查 billing 里已付账单的合计（不再是点单金额，M5.2）。
 */
export async function getMemberHistory(phone: string, opts: { limit?: number; now?: Date } = {}): Promise<MemberHistory> {
  const limit = opts.limit ?? HISTORY_LIMIT;
  const [stats, rows] = await Promise.all([
    getReservationStatsByPhones([phone], opts.now).then((m) => m.get(phone) ?? EMPTY),
    db
      .select({
        id: reservations.id,
        branchId: reservations.branchId,
        startAt: reservations.startAt,
        partySize: reservations.partySize,
        status: reservations.status,
        sessionId: reservations.sessionId,
      })
      .from(reservations)
      .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.phone, phone)))
      .orderBy(desc(reservations.startAt), desc(reservations.id))
      .limit(limit + 1),
  ]);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);

  const sessionIds = page.flatMap((r) => (r.sessionId === null ? [] : [r.sessionId]));
  const paid = await getPaidTotalsBySessions(sessionIds);

  const visits = page.map(({ sessionId, ...r }) => ({ ...r, paidCents: sessionId === null ? null : (paid.get(sessionId) ?? null) }));
  return { stats, visits, hasMore, paidCents: visits.reduce((sum, v) => sum + (v.paidCents ?? 0), 0) };
}
