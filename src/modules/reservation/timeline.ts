// 时间轴要的静态部分（桌、营业区间、在座客人）。预订本身用列表那份行数据，乐观更新两边一起动。
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { listAreas, listTables } from "@/modules/branch-tables";
import { getBranch, getOpenIntervals } from "@/modules/branches";
import { getFloor } from "@/modules/qr-ordering";
import { businessDayRange } from "./business-day";
import { reservations } from "./schema";
import { getBookingRules } from "./service";
import type { Timeline, TimelineSession } from "./timeline-layout";

export async function getTimeline(branchId: number, date: string, now = new Date()): Promise<Timeline | null> {
  const branch = await getBranch(branchId);
  if (!branch) return null;
  const [open, range, rules, areas, tables, floor] = await Promise.all([
    getOpenIntervals(branch, date),
    businessDayRange(branch, date),
    getBookingRules(branchId),
    listAreas(branchId),
    listTables(branchId),
    getFloor(branchId, now),
  ]);

  const sessions = floor.tables.flatMap((t): TimelineSession[] => {
    const s = t.session;
    if (!s) return [];
    const closed = t.state === "cleaning";
    // 超时的客人还坐着：画到现在；刚关台的画到关台时刻（后面接清台缓冲）。
    const end = closed ? (s.closedAt ?? floor.now) : Math.max(s.expectedEndAt ?? s.openedAt + rules.durationMinutes * 60_000, floor.now);
    if (s.openedAt >= range.to.getTime() || end <= range.from.getTime()) return [];
    return [{ id: s.id, tableId: t.id, partySize: s.partySize, reservationId: null, closed, start: Math.max(s.openedAt, range.from.getTime()), end }];
  });
  if (sessions.length > 0) {
    const seated = await db
      .select({ id: reservations.id, sessionId: reservations.sessionId })
      .from(reservations)
      .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.branchId, branchId), inArray(reservations.sessionId, sessions.map((s) => s.id))));
    const bySession = new Map(seated.map((r) => [r.sessionId, r.id]));
    for (const s of sessions) s.reservationId = bySession.get(s.id) ?? null;
  }

  const used = new Set(tables.map((t) => t.areaId));
  return {
    open: open.map((i) => ({ start: i.start.getTime(), end: i.end.getTime() })),
    slotMinutes: rules.slotMinutes,
    durationMinutes: rules.durationMinutes,
    turnoverMinutes: rules.turnoverMinutes,
    areas: areas.filter((a) => used.has(a.id)).map((a) => ({ id: a.id, name: a.name })),
    // 按桌号的自然顺序：A2 排在 A10 前面
    tables: tables
      .map((t) => ({ id: t.id, code: t.code, areaId: t.areaId, capacityMin: t.capacityMin, capacityMax: t.capacityMax }))
      .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true })),
    sessions,
  };
}
