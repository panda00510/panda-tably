"use server";

import { refresh } from "next/cache";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { ORDER_TYPES, replaceTaxRules, taxRulesInput, type OrderType, type SaveTaxRulesResult, type TaxRuleDraft } from "@/modules/billing";
import { markSetup } from "@/modules/branches";

/**
 * 保存某家门店的税费规则：changes 里带了哪种订单类型就整组替换哪种；什么都没带 = 只是确认「默认值没问题」。
 * 分店经理（本店）或总部管理员可改；server action 可被任何页面调用，所以这里自己查权限。
 */
export async function saveTaxRulesAction(branchId: number, changes: Partial<Record<OrderType, TaxRuleDraft[]>>): Promise<SaveTaxRulesResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  // 全部校验过再写，不会写一半。
  const parsed: [OrderType, TaxRuleDraft[]][] = [];
  for (const [type, rules] of Object.entries(changes ?? {})) {
    const r = taxRulesInput.min(1).safeParse(rules);
    if (!ORDER_TYPES.includes(type as OrderType) || !r.success) return { ok: false, error: "invalid" };
    parsed.push([type as OrderType, r.data]);
  }
  for (const [type, rules] of parsed) await replaceTaxRules(branchId, type, rules);
  await markSetup(branchId, "taxReviewedAt"); // 经理保存过 = 看过了（开店清单）
  refresh();
  return { ok: true };
}
