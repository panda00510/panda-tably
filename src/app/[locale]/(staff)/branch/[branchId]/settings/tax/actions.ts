"use server";

import { refresh } from "next/cache";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { ORDER_TYPES, replaceTaxRules, type OrderType, type SaveTaxRulesResult, type TaxRuleDraft } from "@/modules/billing";
import { ZodError } from "zod";

/** 保存某家门店某种订单类型的税费规则。分店经理（本店）或总部管理员可改；server action 可被任何页面调用，所以这里自己查权限。 */
export async function saveTaxRulesAction(branchId: number, orderType: OrderType, rules: TaxRuleDraft[]): Promise<SaveTaxRulesResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  if (!ORDER_TYPES.includes(orderType)) return { ok: false, error: "invalid" };
  try {
    await replaceTaxRules(branchId, orderType, rules);
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "invalid" };
    throw e;
  }
  refresh();
  return { ok: true };
}
