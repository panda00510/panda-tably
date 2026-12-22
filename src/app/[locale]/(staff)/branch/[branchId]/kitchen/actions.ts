"use server";

import { z } from "zod";
import { requireBranchAccess } from "@/modules/auth";
import { acknowledgeCancellations, listKitchenTickets, markBatchServed, markLineServed, undoBatchServed, undoLineServed, type KitchenActionResult, type KitchenOpResult } from "@/modules/qr-ordering";

// 出单列表的操作。server action 可被任何页面调用，所以每个都自己查权限：出单是现场操作，本店所有员工都能做。
// 批次 / 订单行 id 来自浏览器，不可信：先用 zod 拦，门店范围由 service 按 branchId 限定（别店的一律「不存在」）。
// 无论成败都带回最新的列表，界面直接用它覆盖乐观更新的结果。

const idInput = z.int().positive();

async function respond(branchId: number, result: KitchenOpResult | "invalid"): Promise<KitchenActionResult> {
  const state = await listKitchenTickets(branchId);
  if (result === "invalid") return { ok: false, reason: "invalid", state };
  return result.ok ? { ok: true, changed: result.changed, state } : { ok: false, reason: result.reason, state };
}

async function run(branchId: number, id: number, op: (branchId: number, id: number) => Promise<KitchenOpResult | "invalid">) {
  await requireBranchAccess(branchId);
  const ok = idInput.safeParse(id);
  return respond(branchId, ok.success ? await op(branchId, ok.data) : "invalid");
}

export async function markServedAction(branchId: number, batchId: number) {
  return run(branchId, batchId, markBatchServed);
}

export async function undoServedAction(branchId: number, batchId: number) {
  return run(branchId, batchId, undoBatchServed);
}

export async function serveLineAction(branchId: number, lineId: number) {
  return run(branchId, lineId, markLineServed);
}

export async function undoLineAction(branchId: number, lineId: number) {
  return run(branchId, lineId, undoLineServed);
}

/** 「知道了」：厨房看到了这道菜的退菜。 */
export async function acknowledgeCancelAction(branchId: number, lineId: number, upTo: number) {
  return run(branchId, lineId, async (branch, line) => (idInput.safeParse(upTo).success ? acknowledgeCancellations(branch, line, upTo) : "invalid"));
}
