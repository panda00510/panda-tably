import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { dbId } from "@/lib/input";
import type { Executor } from "@/modules/branch-tables";
import { CANCEL_NOTE_MAX, CANCEL_REASONS, type CancelFailReason } from "./cancel-types";
import { idempotencyKey, noteInput } from "./cart";
import { syncBatch } from "./kitchen";
import { orderBatches, orderLineCancellations, orderLines } from "./schema";
import { lockSession, SessionNotFoundError, type TableSession } from "./service";

export const cancelInput = z
  .object({
    lineId: dbId,
    quantity: z.int().min(1).max(20),
    expectedRemaining: z.int().min(1).max(20),
    reason: z.enum(CANCEL_REASONS),
    note: noteInput(CANCEL_NOTE_MAX),
    requestKey: idempotencyKey,
  })
  .refine((v) => v.reason !== "other" || v.note !== null, { path: ["note"] });

/** 谁在退：已出的菜只有 canCancelServed（经理及以上）能退，权限由调用方按登录员工给出。 */
export type CancelActor = { staffId: number | null; canCancelServed: boolean };

export type CancelLineResult = { ok: true; replayed: boolean; session: TableSession } | { ok: false; reason: Exclude<CancelFailReason, "invalid"> };

/**
 * 退一行里的若干份。必须在事务里调用（billing 的 cancelDish 在同一事务里重算未付账单）。
 * 先锁会话行：和另一个人退菜、厨房出菜、食客提交、结账、关台全部串行。
 * 只有还在用餐（= 没结账、没关台）的桌能退；同一个 requestKey 重试只退一次，份数或原因和那次不一样返回 changed。
 */
export async function cancelOrderLine(
  tx: Executor,
  branchId: number,
  sessionId: number,
  input: z.input<typeof cancelInput>,
  actor: CancelActor,
  now = new Date(),
): Promise<CancelLineResult> {
  const data = cancelInput.parse(input);
  let session: TableSession;
  try {
    session = await lockSession(tx, branchId, sessionId);
  } catch (e) {
    if (e instanceof SessionNotFoundError) return { ok: false, reason: "not_found" };
    throw e;
  }
  const [found] = await tx
    .select({ line: orderLines, batch: orderBatches })
    .from(orderLines)
    .innerJoin(orderBatches, eq(orderBatches.id, orderLines.batchId))
    .where(and(eq(orderBatches.sessionId, session.id), eq(orderLines.id, data.lineId)));
  if (!found) return { ok: false, reason: "not_found" };
  const [prior] = await tx
    .select({ quantity: orderLineCancellations.quantity, reason: orderLineCancellations.reason })
    .from(orderLineCancellations)
    .where(and(eq(orderLineCancellations.lineId, data.lineId), eq(orderLineCancellations.requestKey, data.requestKey)));
  // 同一个键换了内容：不是重试。按「画面过期」拒绝，免得告诉员工退了其实没退的份数。
  if (prior) return prior.quantity === data.quantity && prior.reason === data.reason ? { ok: true, replayed: true, session } : { ok: false, reason: "changed" };
  if (session.status !== "open") return { ok: false, reason: "closed" };

  const [done] = await tx
    .select({ n: sql<number>`coalesce(sum(${orderLineCancellations.quantity}), 0)::int` })
    .from(orderLineCancellations)
    .where(eq(orderLineCancellations.lineId, data.lineId));
  const remaining = found.line.quantity - done!.n;
  if (remaining !== data.expectedRemaining || data.quantity > remaining) return { ok: false, reason: "changed" };
  const served = found.line.servedAt !== null;
  if (served && !actor.canCancelServed) return { ok: false, reason: "needs_manager" };

  await tx.insert(orderLineCancellations).values({
    brandId: CURRENT_BRAND_ID,
    branchId,
    lineId: data.lineId,
    quantity: data.quantity,
    reason: data.reason,
    note: data.note,
    served,
    cancelledBy: actor.staffId,
    cancelledAt: now,
    requestKey: data.requestKey,
  });
  // 剩下的菜可能都出齐了（或整批退光了）：批次状态跟着重算。
  await syncBatch(tx, found.batch, now);
  return { ok: true, replayed: false, session };
}
