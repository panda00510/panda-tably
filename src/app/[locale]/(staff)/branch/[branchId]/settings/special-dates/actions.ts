"use server";

import { refresh } from "next/cache";
import { ZodError } from "zod";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { replaceSpecialDates } from "@/modules/branches";
import type { SaveSpecialDatesResult } from "@/modules/branches/components";

/** 保存某家门店今天及以后的特殊日期（休息 / 临时改时段）。分店经理（本店）或总部管理员可改。 */
export async function saveSpecialDatesAction(branchId: number, entries: unknown): Promise<SaveSpecialDatesResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  try {
    await replaceSpecialDates(branchId, entries);
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "invalid" };
    throw e;
  }
  refresh();
  return { ok: true };
}
