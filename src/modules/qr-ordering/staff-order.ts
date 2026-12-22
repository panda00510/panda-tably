import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { addLineInput, idempotencyKey, insertBatch, MAX_CART_LINES, menuIndex, priceLine } from "./cart";
import { orderBatches } from "./schema";
import { lockSession, SessionNotFoundError } from "./service";
import type { StaffOrderInput, StaffOrderResult } from "./staff-order-types";

export const staffOrderInput = z.object({
  items: z.array(addLineInput.omit({ clientKey: true })).min(1).max(MAX_CART_LINES),
  idempotencyKey,
});

/**
 * 员工代点（D35）：员工挑好的菜直接成一批送厨房，记下是哪位员工；不碰客人的共享购物车。
 * 菜单、价格、售罄和选项规则和客人提交同一套，价格只在服务端算。有一道点不了就整单不下，说明是哪几道。
 * 和客人提交一样：锁会话行串行、同一个幂等键只下一次。
 */
export async function submitStaffOrder(branchId: number, sessionId: number, input: StaffOrderInput, staffId: number | null): Promise<StaffOrderResult> {
  const data = staffOrderInput.parse(input);
  try {
    return await db.transaction(async (tx) => {
      const session = await lockSession(tx, branchId, sessionId);
      const [prior] = await tx
        .select({ seq: orderBatches.seq })
        .from(orderBatches)
        .where(and(eq(orderBatches.sessionId, session.id), eq(orderBatches.idempotencyKey, data.idempotencyKey)));
      if (prior) return { ok: true, seq: prior.seq, replayed: true };
      if (session.status !== "open") return { ok: false, reason: "closed" };

      const menu = await menuIndex(session.branchId, tx);
      const priced = data.items.map((line) => ({ line, ...priceLine(menu, line.itemId, line.options) }));
      const bad = priced.flatMap((p, index) => (p.problem ? [{ index, why: p.problem }] : []));
      if (bad.length > 0) return { ok: false, reason: "unavailable", bad };

      const batch = await insertBatch(
        tx,
        session,
        data.idempotencyKey,
        priced.map((p) => ({ ...p.line, item: p.item!, unitPriceCents: p.unitPriceCents! })),
        staffId,
      );
      return { ok: true, seq: batch.seq, replayed: false };
    });
  } catch (e) {
    if (e instanceof SessionNotFoundError) return { ok: false, reason: "not_found" };
    throw e;
  }
}
