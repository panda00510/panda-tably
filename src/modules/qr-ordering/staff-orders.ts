import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import type { StaffOrder } from "./cancel-types";
import { listOrders } from "./cart";
import { tableSessions } from "./schema";

/** 员工桌台面板里的已点菜品（退菜从这里做）。限定本店：别店的、不存在的会话返回空列表。 */
export async function listStaffOrders(branchId: number, sessionId: number): Promise<StaffOrder[]> {
  // 只读、面板开着时每 4 秒一次：不锁会话行，免得和下单、结账排队。
  const [session] = await db
    .select({ id: tableSessions.id })
    .from(tableSessions)
    .where(and(eq(tableSessions.brandId, CURRENT_BRAND_ID), eq(tableSessions.branchId, branchId), eq(tableSessions.id, sessionId)));
  if (!session) return [];
  const orders = await listOrders(sessionId);
  return orders.map((o) => ({
    seq: o.seq,
    createdAt: o.createdAt.getTime(),
    byStaff: o.placedBy !== null,
    lines: o.lines.map((l) => ({
      id: l.id,
      name: l.name,
      options: l.options,
      note: l.note,
      ordered: l.quantity,
      remaining: l.remaining,
      served: l.servedAt !== null,
      cancellations: l.cancellations.map((c) => ({ id: c.id, quantity: c.quantity, reason: c.reason, note: c.note, at: c.cancelledAt.getTime() })),
    })),
  }));
}
