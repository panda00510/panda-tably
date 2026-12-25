"use server";

import { dbId, isDbId } from "@/lib/input";
import type { FloorActionResult, UnservedBatch } from "@/modules/branch-tables";
import { hasRole, requireBranchAccess } from "@/modules/auth";
import { billError, cancelDish, closeWithoutPayment, generateBill, hasUnpaidOrders, markBillPaid, toBillView, type BillLoadResult, type BillPayResult, type PaymentMethod } from "@/modules/billing";
import {
  cancelInput,
  clearSession,
  extendSession,
  getGuestMenu,
  listStaffOrders,
  listUnservedBatches,
  moveSession,
  openTable,
  resolveRequest,
  runFloorAction,
  staffOrderInput,
  submitStaffOrder,
  type CancelDishResult,
  type CancelInput,
  type StaffOrderInput,
  type StaffOrderResult,
  type StaffOrdersView,
} from "@/modules/qr-ordering";
import { completeReservationForSession, getStaffFloor, seatReservation } from "@/modules/reservation";

// 桌态看板的操作。server action 可被任何页面调用，所以每个都自己查权限：
// 开台、换桌、关台、清台都是现场操作，本店所有员工都能做（和估清一样），别家门店的员工不行。
// 入参来自浏览器，不可信：数值由 service 里的 zod 校验，openedBy 一律取登录的员工，不信任传来的值。
// 桌态一律用 reservation 模块的 getStaffFloor 读：比 qr-ordering 的 getFloor 多带「下一个订座」的客人姓名和人数。

/**
 * 把入座的预订标为已完成。在付款 / 关台 / 清台的事务之外：走到这里时前一步已经生效，
 * 这步失败不能把结果报成失败，只记日志（只记门店、会话 id 和错误信息，不含客人资料）。清台时会再补一次。
 */
async function completeReservation(branchId: number, sessionId: number) {
  try {
    await completeReservationForSession(branchId, sessionId);
  } catch (e) {
    console.error(`[floor] 预订没能标为已完成（branch ${branchId}, session ${sessionId}）：`, e instanceof Error ? e.message : e);
  }
}

export async function openTableAction(branchId: number, tableId: number, input: { partySize: number | null; durationMinutes: number }) {
  const staff = await requireBranchAccess(branchId);
  // 只取这两个字段，不整个展开：浏览器多塞一个 blockId，就能绕过入座规则占用别人预订的桌。
  return runFloorAction(branchId, () => openTable(branchId, { partySize: input?.partySize, durationMinutes: input?.durationMinutes, tableId, openedBy: staff.id }), getStaffFloor);
}

/** 预订入座：采用预订已有的占用开台。被拒时（太早、桌上还有人……）按桌态看板的错误格式返回。 */
export async function seatReservationAction(branchId: number, reservationId: number): Promise<FloorActionResult> {
  const staff = await requireBranchAccess(branchId);
  const out: { rejected?: Awaited<ReturnType<typeof seatReservation>> } = {};
  const result = await runFloorAction(
    branchId,
    async () => {
      const r = await seatReservation(branchId, dbId.parse(reservationId), { openedBy: staff.id });
      if (!r.ok) out.rejected = r;
    },
    getStaffFloor,
  );
  const r = out.rejected;
  if (!r || r.ok) return result;
  const floor = result.floor;
  if (r.reason === "table_in_use") return { ok: false, error: "inUse", inUse: r.state, floor };
  return { ok: false, error: "reservation", reason: r.reason, startsAt: r.reason === "too_early" ? r.opensAt.getTime() : null, floor };
}

export async function moveSessionAction(branchId: number, sessionId: number, toTableId: number) {
  await requireBranchAccess(branchId);
  return runFloorAction(branchId, () => moveSession(branchId, dbId.parse(sessionId), dbId.parse(toTableId)), getStaffFloor);
}

/**
 * 不结账直接关台。下过单却没付款的桌被拦下（返回 unpaid，界面引导去结账）；
 * 只有经理及以上能带 force 强制关台（吃霸王餐被发现、老板免单等）。没点过菜的桌谁都能关。
 * 关台（这里和结账 payBillAction）之后把入座的预订标为已完成；那一步失败的话，清台（clearSessionAction）时补上。
 */
export async function closeSessionAction(branchId: number, sessionId: number, force = false, confirmUnserved = false) {
  const staff = await requireBranchAccess(branchId);
  const forced = force && hasRole(staff, "branch_manager");
  let unpaid = false;
  let unserved: UnservedBatch[] = [];
  const result = await runFloorAction(
    branchId,
    async () => {
      dbId.parse(sessionId);
      if (!forced && (await hasUnpaidOrders(branchId, sessionId))) {
        unpaid = true;
        return;
      }
      // D16：厨房还有没出的单，先让员工看清列表、确认后再关（confirmUnserved）。
      if (!confirmUnserved) {
        unserved = await listUnservedBatches(branchId, sessionId);
        if (unserved.length > 0) return;
      }
      // 关台时在会话行锁下再查一次：上面查完之后客人可能刚下了单。
      if (!(await closeWithoutPayment(branchId, sessionId, { force: forced, closedBy: staff.id }))) {
        unpaid = true;
        return;
      }
      await completeReservation(branchId, sessionId);
    },
    getStaffFloor,
  );
  if (unpaid) return { ok: false as const, error: "unpaid" as const, floor: result.floor };
  if (unserved.length > 0) return { ok: false as const, error: "unserved" as const, unserved, floor: result.floor };
  return result;
}

/** 延长用餐 30 分钟（D9）。后面有订座挡着时返回 booked（带冲突订座的开始时间），占用不变。 */
export async function extendSessionAction(branchId: number, sessionId: number) {
  await requireBranchAccess(branchId);
  return runFloorAction(branchId, () => extendSession(branchId, dbId.parse(sessionId)), getStaffFloor);
}

/** 打开结账面板：按这桌当前所有下单重新生成（未付）账单。 */
export async function loadBillAction(branchId: number, sessionId: number): Promise<BillLoadResult> {
  await requireBranchAccess(branchId);
  try {
    return { ok: true, bill: toBillView(await generateBill(branchId, dbId.parse(sessionId))) };
  } catch (e) {
    return { ok: false, error: billError(e) };
  }
}

/**
 * 标记已付：账单冻结 + 关台（同一个事务，billing 里），随后把入座的预订标为已完成。
 * 预订这一步在事务外且幂等：它失败不影响付款结果（桌已关，没法再点「标记已付」），员工清台时补上。
 */
export async function payBillAction(
  branchId: number,
  sessionId: number,
  method: PaymentMethod,
  expectedTotalCents: number,
  confirmUnserved = false,
): Promise<BillPayResult> {
  const staff = await requireBranchAccess(branchId);
  if (!isDbId(sessionId)) return { ok: false, error: "invalid", floor: await getStaffFloor(branchId) };
  // D16：厨房还有没出的单，先把列表带回去让员工确认；确认后（confirmUnserved）再付款关台。
  if (!confirmUnserved) {
    const unserved = await listUnservedBatches(branchId, sessionId);
    if (unserved.length > 0) return { ok: false, error: "unserved", unserved, floor: await getStaffFloor(branchId) };
  }
  let outcome: { bill: ReturnType<typeof toBillView>; stale: boolean; alreadyPaid: boolean } | { error: ReturnType<typeof billError> | "nothingDue" };
  try {
    const r = await markBillPaid(branchId, sessionId, { method, expectedTotalCents, paidBy: staff.id });
    if (r.ok) await completeReservation(branchId, sessionId);
    outcome = !r.ok && r.reason === "nothing_due" ? { error: "nothingDue" } : { bill: toBillView(r.bill), stale: !r.ok, alreadyPaid: r.ok && !r.changed };
  } catch (e) {
    outcome = { error: billError(e) };
  }
  const floor = await getStaffFloor(branchId);
  if ("error" in outcome) return { ok: false, error: outcome.error, floor };
  return outcome.stale ? { ok: false, error: "stale", bill: outcome.bill, floor } : { ok: true, bill: outcome.bill, floor, alreadyPaid: outcome.alreadyPaid };
}

export async function clearSessionAction(branchId: number, sessionId: number) {
  await requireBranchAccess(branchId);
  return runFloorAction(
    branchId,
    async () => {
      await clearSession(branchId, dbId.parse(sessionId));
      // 只改还停在 seated 的预订：付款 / 关台那次没标上的，在这里补。
      await completeReservation(branchId, sessionId);
    },
    getStaffFloor,
  );
}

/** 客人的请求标为已处理（D31）。门店范围由 service 按 branchId 限定，别店的请求一律 notFound。 */
export async function resolveRequestAction(branchId: number, requestId: number) {
  const staff = await requireBranchAccess(branchId);
  return runFloorAction(branchId, () => resolveRequest(branchId, dbId.parse(requestId), staff.id), getStaffFloor);
}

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

/** 员工代点（D35）：记到登录的员工名下，不信任传来的值。 */
export async function submitStaffOrderAction(branchId: number, sessionId: number, input: StaffOrderInput): Promise<StaffOrderResult> {
  const staff = await requireBranchAccess(branchId);
  if (!isDbId(sessionId) || !staffOrderInput.safeParse(input).success) return { ok: false, reason: "invalid" };
  return submitStaffOrder(branchId, sessionId, input, staff.id);
}
