"use server";

import { isDbId } from "@/lib/input";
import { hasRole, requireBranchAccess } from "@/modules/auth";
import { cancelDish } from "@/modules/billing";
import { cancelInput, getGuestMenu, listStaffOrders, type CancelDishResult, type CancelInput, type StaffOrdersView } from "@/modules/qr-ordering";

// 桌台面板里留下的两个 server action：退菜和代点菜单。开台、换桌、结账等操作走可中断的接口
// /api/branch/<id>/floor/<op>（M13）。server action 可被任何页面调用，所以每个都自己查权限。

async function ordersView(branchId: number, sessionId: number, canCancelServed: boolean): Promise<StaffOrdersView> {
  return { orders: isDbId(sessionId) ? await listStaffOrders(branchId, sessionId) : [], canCancelServed };
}

/** 退菜（D34）。没出的菜本店员工都能退；出了的要经理及以上，按登录员工判断，不信任界面。 */
export async function cancelDishAction(branchId: number, sessionId: number, input: CancelInput): Promise<CancelDishResult> {
  const staff = await requireBranchAccess(branchId);
  const canCancelServed = hasRole(staff, "branch_manager");
  const parsed = cancelInput.safeParse(input);
  const result = parsed.success && isDbId(sessionId) ? await cancelDish(branchId, sessionId, input, { staffId: staff.id, canCancelServed }) : ({ ok: false, reason: "invalid" } as const);
  const view = await ordersView(branchId, sessionId, canCancelServed);
  return result.ok ? { ok: true, view } : { ok: false, error: result.reason, view };
}

/** 员工代点用的菜单：和客人看到的同一份（本店价格、售罄）。 */
export async function loadStaffMenuAction(branchId: number) {
  await requireBranchAccess(branchId);
  return getGuestMenu(branchId);
}
