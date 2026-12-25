"use server";

import { refresh } from "next/cache";
import { ZodError } from "zod";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { replaceSpecialDates, specialDatesSchema } from "@/modules/branches";
import type { SaveSpecialDatesResult } from "@/modules/branches/components";
import { saveUnlessBookingsLost } from "@/modules/reservation";

/** 保存某家门店今天及以后的特殊日期（休息 / 临时改时段）。分店经理（本店）或总部管理员可改。 */
export async function saveSpecialDatesAction(branchId: number, entries: unknown, confirmed?: number[]): Promise<SaveSpecialDatesResult> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  try {
    // 有预订会扑空就先不保存，把名单给界面确认（D40）。
    const affected = await saveUnlessBookingsLost(branchId, { specials: specialDatesSchema.parse(entries) }, confirmed, (tx) => replaceSpecialDates(branchId, entries, new Date(), tx));
    if (affected) return { ok: false, error: "affected", affected };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: "invalid" };
    throw e;
  }
  refresh();
  return { ok: true };
}
