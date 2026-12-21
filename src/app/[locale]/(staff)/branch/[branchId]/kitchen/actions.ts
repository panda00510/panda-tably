"use server";

import { z } from "zod";
import { requireBranchAccess } from "@/modules/auth";
import { listKitchenTickets, markBatchServed, undoBatchServed, type KitchenActionResult, type KitchenOpResult } from "@/modules/qr-ordering";

// 出单列表的操作。server action 可被任何页面调用，所以每个都自己查权限：出单是现场操作，本店所有员工都能做。
// 批次 id 来自浏览器，不可信：先用 zod 拦，门店范围由 service 按 branchId 限定（别店的批次一律「不存在」）。
// 无论成败都带回最新的列表，界面直接用它覆盖乐观更新的结果。

const batchInput = z.int().positive();

async function respond(branchId: number, result: KitchenOpResult | "invalid"): Promise<KitchenActionResult> {
  const state = await listKitchenTickets(branchId);
  if (result === "invalid") return { ok: false, reason: "invalid", state };
  return result.ok ? { ok: true, changed: result.changed, state } : { ok: false, reason: result.reason, state };
}

export async function markServedAction(branchId: number, batchId: number) {
  await requireBranchAccess(branchId);
  const ok = batchInput.safeParse(batchId);
  return respond(branchId, ok.success ? await markBatchServed(branchId, ok.data) : "invalid");
}

export async function undoServedAction(branchId: number, batchId: number) {
  await requireBranchAccess(branchId);
  const ok = batchInput.safeParse(batchId);
  return respond(branchId, ok.success ? await undoBatchServed(branchId, ok.data) : "invalid");
}
