"use server";

import { refresh } from "next/cache";
import { ZodError } from "zod";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { updateBookingRules, type BookingRulesInput } from "@/modules/reservation";
import type { SaveRulesResult } from "@/modules/reservation/components";

/** 保存某家门店的订座规则。分店经理（本店）或总部管理员可改；server action 可被任何页面调用，所以这里自己查权限。 */
export async function saveBookingRulesAction(branchId: number, rules: BookingRulesInput): Promise<SaveRulesResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  try {
    await updateBookingRules(branchId, rules);
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "invalid" };
    throw e;
  }
  refresh();
  return { ok: true };
}
