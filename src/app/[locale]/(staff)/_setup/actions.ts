"use server";

import { refresh } from "next/cache";
import { forbidden } from "next/navigation";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { markSetup, type SetupMark } from "@/modules/branches";

// server action 可以被任何页面调用，所以自己查权限和门店 id。
async function mark(branchId: number, what: SetupMark) {
  if (!Number.isSafeInteger(branchId) || branchId <= 0) forbidden();
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  await markSetup(branchId, what);
}

export async function dismissSetupAction(branchId: number) {
  await mark(branchId, "dismissedAt");
  refresh();
}

/** 点了「打印」。浏览器不告诉页面有没有真的打出来，点过就算。 */
export async function markQrPrintedAction(branchId: number) {
  await mark(branchId, "qrPrintedAt");
}
