"use server";

import { refresh } from "next/cache";
import { isDbId } from "@/lib/input";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { correctPaymentMethod, type CorrectionResult, type PaymentMethod } from "@/modules/billing";

/** 付款方式更正（D37）：经理及以上；只改方式不改金额，只限当前营业日（service 里查）。谁改的取登录员工。 */
export async function correctPaymentMethodAction(
  branchId: number,
  billId: number,
  input: { from: PaymentMethod; to: PaymentMethod; requestKey: string },
): Promise<CorrectionResult> {
  const staff = await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  if (!isDbId(billId)) return { ok: false, reason: "invalid" };
  const result = await correctPaymentMethod(branchId, billId, input, staff.id);
  refresh(); // 成功和「刚被别人改过」都让页面换成最新数字
  return result;
}
