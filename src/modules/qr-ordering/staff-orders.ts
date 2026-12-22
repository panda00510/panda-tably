import { db } from "@/lib/db";
import type { StaffOrder } from "./cancel-types";
import { listOrders } from "./cart";
import { lockSession, SessionNotFoundError } from "./service";

/** 员工桌台面板里的已点菜品（退菜从这里做）。限定本店：别店的、不存在的会话返回空列表。 */
export async function listStaffOrders(branchId: number, sessionId: number): Promise<StaffOrder[]> {
  const orders = await db.transaction(async (tx) => {
    await lockSession(tx, branchId, sessionId);
    return listOrders(sessionId, tx);
  }).catch((e) => {
    if (e instanceof SessionNotFoundError) return [];
    throw e;
  });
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
