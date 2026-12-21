"use server";

import { refresh } from "next/cache";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { menuActionError, setBranchItem, type MenuActionResult } from "@/modules/hq-menu";

// 分店菜单开关。server action 可被任何页面调用，所以每个都自己查权限：
// 估清是现场操作，本店所有员工都能做；上下架改的是本店菜单，要分店经理及以上。

async function save(branchId: number, itemId: number, patch: { soldOut?: boolean; enabled?: boolean }): Promise<MenuActionResult> {
  try {
    await setBranchItem(branchId, itemId, patch);
  } catch (e) {
    return menuActionError(e);
  }
  refresh();
  return { ok: true };
}

export async function setSoldOutAction(branchId: number, itemId: number, soldOut: boolean) {
  await requireBranchAccess(branchId);
  return save(branchId, itemId, { soldOut });
}

export async function setOnMenuAction(branchId: number, itemId: number, enabled: boolean) {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  return save(branchId, itemId, { enabled });
}
