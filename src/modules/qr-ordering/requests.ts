import { and, asc, count, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import type { FloorRequest } from "@/modules/branch-tables";
import { lockOpenSession } from "./cart";
import type { GuestRequest, ServiceKind, ServiceMark } from "./guest-types";
import { stillOrdered } from "./lines";
import { orderBatches, orderLines, serviceRequestMarks, serviceRequests } from "./schema";

// 桌边请求（D31）：加水、需要帮忙、买单。发起和关台都先锁会话行，所以关台时不会漏下一条没清掉的请求；
// 「同一桌同一种最多一个没处理的」由部分唯一索引保证。

/** 处理完的请求在客人手机上再显示多久「已处理」。 */
const DONE_SHOWN_MS = 2 * 60_000;

export class RequestNotFoundError extends Error {
  constructor(id: number) {
    super(`Service request ${id} not found`);
  }
}

const openRequest = isNull(serviceRequests.resolvedAt);

/**
 * on = 叫服务员（已经叫过且没处理就什么也不做）；off = 撤回。会话已关台抛 SessionClosedError。
 * 带 mark 时，序号不比这个页面办过的大（晚到的旧请求、同一次的重试）就什么都不改。
 */
export async function setServiceRequest(sessionId: number, kind: ServiceKind, on: boolean, mark?: ServiceMark, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const session = await lockOpenSession(tx, sessionId);
    if (mark) {
      const newer = await tx
        .insert(serviceRequestMarks)
        .values({ brandId: CURRENT_BRAND_ID, sessionId, kind, clientId: mark.clientId, seq: mark.seq })
        .onConflictDoUpdate({
          target: [serviceRequestMarks.sessionId, serviceRequestMarks.kind, serviceRequestMarks.clientId],
          set: { seq: mark.seq },
          setWhere: lt(serviceRequestMarks.seq, mark.seq),
        })
        .returning({ seq: serviceRequestMarks.seq });
      if (newer.length === 0) return;
    }
    if (on) await tx.insert(serviceRequests).values({ brandId: CURRENT_BRAND_ID, branchId: session.branchId, sessionId, kind, createdAt: now }).onConflictDoNothing();
    else
      await tx
        .update(serviceRequests)
        .set({ resolvedAt: now, resolution: "cancelled" })
        .where(and(eq(serviceRequests.sessionId, sessionId), eq(serviceRequests.kind, kind), openRequest));
  });
}

/** 客人看到的：每种只看最新一条。撤回的、清掉的、处理很久的不出现。 */
export async function listGuestRequests(sessionId: number, now = new Date()): Promise<GuestRequest[]> {
  const rows = await db
    .select()
    .from(serviceRequests)
    .where(and(eq(serviceRequests.brandId, CURRENT_BRAND_ID), eq(serviceRequests.sessionId, sessionId)))
    .orderBy(desc(serviceRequests.id));
  const latest = new Map<ServiceKind, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.kind)) latest.set(r.kind, r);
  return [...latest.values()].flatMap((r): GuestRequest[] => {
    if (!r.resolvedAt) return [{ kind: r.kind, status: "waiting" }];
    return r.resolution === "done" && now.getTime() - r.resolvedAt.getTime() < DONE_SHOWN_MS ? [{ kind: r.kind, status: "done" }] : [];
  });
}

/** 员工点「已处理」。限定本店（别店的一律「不存在」）；已经处理 / 撤回过的原样返回 false，两个人同时点安全。 */
export async function resolveRequest(branchId: number, requestId: number, staffId: number | null, now = new Date()): Promise<boolean> {
  const mine = and(eq(serviceRequests.brandId, CURRENT_BRAND_ID), eq(serviceRequests.branchId, branchId), eq(serviceRequests.id, requestId));
  const changed = await db
    .update(serviceRequests)
    .set({ resolvedAt: now, resolution: "done", resolvedBy: staffId })
    .where(and(mine, openRequest))
    .returning({ id: serviceRequests.id });
  if (changed.length > 0) return true;
  const [found] = await db.select({ id: serviceRequests.id }).from(serviceRequests).where(mine);
  if (!found) throw new RequestNotFoundError(requestId);
  return false;
}

/** 看板用：本店没处理的请求，按会话分组；买单请求带上还没上桌的菜数（员工要先看一眼厨房）。 */
export async function listFloorRequests(branchId: number): Promise<Map<number, FloorRequest[]>> {
  const rows = await db
    .select()
    .from(serviceRequests)
    .where(and(eq(serviceRequests.brandId, CURRENT_BRAND_ID), eq(serviceRequests.branchId, branchId), openRequest))
    .orderBy(asc(serviceRequests.createdAt), asc(serviceRequests.id));
  const billing = rows.filter((r) => r.kind === "bill").map((r) => r.sessionId);
  const unserved = new Map(
    billing.length === 0
      ? []
      : (
          await db
            .select({ sessionId: orderBatches.sessionId, n: count() })
            .from(orderLines)
            .innerJoin(orderBatches, eq(orderBatches.id, orderLines.batchId))
            .where(and(inArray(orderBatches.sessionId, billing), isNull(orderLines.servedAt), stillOrdered))
            .groupBy(orderBatches.sessionId)
        ).map((r) => [r.sessionId, r.n]),
  );
  const out = new Map<number, FloorRequest[]>();
  for (const r of rows) {
    const list = out.get(r.sessionId) ?? [];
    list.push({ id: r.id, kind: r.kind, createdAt: r.createdAt.getTime(), ...(r.kind === "bill" && { unserved: unserved.get(r.sessionId) ?? 0 }) });
    out.set(r.sessionId, list);
  }
  return out;
}
