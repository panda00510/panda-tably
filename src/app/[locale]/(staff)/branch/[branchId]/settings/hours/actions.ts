"use server";

import { ZodError } from "zod";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { replaceWeeklyHours } from "@/modules/branches";
import type { SaveHoursResult } from "@/modules/branches/components";

/** 保存某家门店的每周营业时段。分店经理（本店）或总部管理员可改；server action 可被任何页面调用，所以这里自己查权限。 */
export async function saveHoursAction(branchId: number, periods: unknown): Promise<SaveHoursResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  try {
    await replaceWeeklyHours(branchId, periods);
    return { ok: true };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "invalid" };
    throw e;
  }
}
