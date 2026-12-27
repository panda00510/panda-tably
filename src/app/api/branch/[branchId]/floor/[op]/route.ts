import { z } from "zod";
import { dbId, isDbId } from "@/lib/input";
import { jsonPost, jsonResponse } from "@/lib/json-route";
import { canAccessBranch, getCurrentStaff, hasRole, type Staff } from "@/modules/auth";
import { billError, closeWithoutPayment, generateBill, getBill, hasUnpaidOrders, markBillPaid, toBillView, type BillLoadResult, type BillPayResult, type PaymentMethod } from "@/modules/billing";
import type { FloorActionResult, UnservedBatch } from "@/modules/branch-tables";
import { clearSession, extendSession, listLiveSessions, listUnservedBatches, moveSession, openTable, resolveRequest, runFloorAction } from "@/modules/qr-ordering";
import { completeReservationForSession, getStaffFloor, seatReservation } from "@/modules/reservation";

// 桌态看板和结账面板的操作（M13）。可中断的接口，不用 server action：后者在浏览器端排队、没有超时，一个卡住后面全发不出去。
// 开台、换桌、关台、清台、收款都是现场操作，本店所有员工都能做（和估清一样），别家门店的员工不行；/api 不经过 proxy，这里自己查。
// 请求体来自浏览器，不可信：数值由这里和 service 里的 zod 校验，操作人一律取登录的员工，不认请求里带的任何身份。
// 浏览器超时或没收到回应会原样重发，所以每个操作都要认得出是同一次（开台 requestKey、换桌 fromTableId、延长 expectedEndAt，其余本身幂等）。
// 桌态一律用 reservation 模块的 getStaffFloor 读：比 qr-ordering 的 getFloor 多带「下一个订座」的客人姓名和人数。

type Body = Record<string, unknown>;
type Op = (branchId: number, staff: Staff, body: Body) => Promise<FloorActionResult | BillLoadResult | BillPayResult>;

/**
 * 把入座的预订标为已完成。在付款 / 关台 / 清台的事务之外：走到这里时前一步已经生效，
 * 这步失败不能把结果报成失败，只记日志（只记门店、会话 id 和错误信息，不含客人资料）。清台时会再补一次，还漏的由 worker 每小时补扫。
 */
async function completeReservation(branchId: number, sessionId: number) {
  try {
    await completeReservationForSession(branchId, sessionId);
  } catch (e) {
    console.error(`[floor] 预订没能标为已完成（branch ${branchId}, session ${sessionId}）：`, e instanceof Error ? e.message : e);
  }
}

const floorOp = (branchId: number, op: () => Promise<unknown>) => runFloorAction(branchId, op, getStaffFloor);

const OPS: Record<string, Op> = {
  // 只取这几个字段，不整个展开：浏览器多塞一个 blockId，就能绕过入座规则占用别人预订的桌。
  open: (branchId, staff, b) =>
    floorOp(branchId, () =>
      openTable(branchId, {
        tableId: b.tableId as number,
        partySize: b.partySize as number | null | undefined,
        durationMinutes: b.durationMinutes as number | undefined,
        requestKey: (b.requestKey ?? "") as string,
        openedBy: staff.id,
      }),
    ),

  // 预订入座：采用预订已有的占用开台。被拒时（太早、桌上还有人……）按桌态看板的错误格式返回。
  seat: async (branchId, staff, b) => {
    const out: { rejected?: Awaited<ReturnType<typeof seatReservation>> } = {};
    const result = await floorOp(branchId, async () => {
      const r = await seatReservation(branchId, dbId.parse(b.reservationId), { openedBy: staff.id });
      if (!r.ok) out.rejected = r;
    });
    const r = out.rejected;
    if (!r || r.ok) return result;
    const floor = result.floor;
    if (r.reason === "table_in_use") return { ok: false, error: "inUse", inUse: r.state, floor };
    return { ok: false, error: "reservation", reason: r.reason, startsAt: r.reason === "too_early" ? r.opensAt.getTime() : null, floor };
  },

  move: (branchId, _staff, b) => floorOp(branchId, () => moveSession(branchId, dbId.parse(b.sessionId), dbId.parse(b.toTableId), new Date(), dbId.parse(b.fromTableId))),

  // 不结账直接关台。下过单却没付款的桌被拦下（返回 unpaid，界面引导去结账）；
  // 只有经理及以上能带 force 强制关台（吃霸王餐被发现、老板免单等）。没点过菜的桌谁都能关。
  // 关台（这里和结账 pay）之后把入座的预订标为已完成；那一步失败的话，清台（clear）时补上。
  close: async (branchId, staff, b) => {
    const forced = !!b.force && hasRole(staff, "branch_manager");
    let unpaid = false;
    let unserved: UnservedBatch[] = [];
    const result = await floorOp(branchId, async () => {
      const sessionId = dbId.parse(b.sessionId);
      // 已经不在用餐（重发的那次、同事先关了或收了款）：不再拦「没付款」「没出菜」，只补预订状态。
      const dining = (await listLiveSessions(branchId)).some((s) => s.id === sessionId && s.status === "open");
      if (dining && !forced && (await hasUnpaidOrders(branchId, sessionId))) {
        unpaid = true;
        return;
      }
      // D16：厨房还有没出的单，先让员工看清列表、确认后再关（confirmUnserved）。
      if (dining && !b.confirmUnserved) {
        unserved = await listUnservedBatches(branchId, sessionId);
        if (unserved.length > 0) return;
      }
      // 关台时在会话行锁下再查一次：上面查完之后客人可能刚下了单。
      if (!(await closeWithoutPayment(branchId, sessionId, { force: forced, closedBy: staff.id }))) {
        unpaid = true;
        return;
      }
      await completeReservation(branchId, sessionId);
    });
    if (unpaid) return { ok: false, error: "unpaid", floor: result.floor };
    if (unserved.length > 0) return { ok: false, error: "unserved", unserved, floor: result.floor };
    return result;
  },

  // 延长用餐 30 分钟（D9）。后面有订座挡着时返回 booked（带冲突订座的开始时间），占用不变。
  extend: (branchId, _staff, b) =>
    floorOp(branchId, () => extendSession(branchId, dbId.parse(b.sessionId), undefined, undefined, z.int().parse(b.expectedEndAt))),

  clear: (branchId, _staff, b) =>
    floorOp(branchId, async () => {
      const sessionId = dbId.parse(b.sessionId);
      await clearSession(branchId, sessionId);
      // 只改还停在 seated 的预订：付款 / 关台那次没标上的，在这里补。
      await completeReservation(branchId, sessionId);
    }),

  // 客人的请求标为已处理（D31）。门店范围由 service 按 branchId 限定，别店的请求一律 notFound。
  resolve: (branchId, staff, b) => floorOp(branchId, () => resolveRequest(branchId, dbId.parse(b.requestId), staff.id)),

  // 打开结账面板：按这桌当前所有下单重新生成（未付）账单。
  bill: async (branchId, _staff, b) => {
    try {
      return { ok: true, bill: toBillView(await generateBill(branchId, dbId.parse(b.sessionId))) };
    } catch (e) {
      return { ok: false, error: billError(e) };
    }
  },

  // 标记已付：账单冻结 + 关台（同一个事务，billing 里），随后把入座的预订标为已完成。
  // 预订这一步在事务外且幂等：它失败不影响付款结果（桌已关，没法再点「标记已付」），员工清台时补上。
  pay: async (branchId, staff, b) => {
    const sessionId = b.sessionId;
    if (!isDbId(sessionId)) return { ok: false, error: "invalid", floor: await getStaffFloor(branchId) };
    // D16：厨房还有没出的单，先把列表带回去让员工确认；确认后（confirmUnserved）再付款关台。
    // 已经收过款的不再问（重发的那次、同事先收了）：直接按「已收款」回。
    if (!b.confirmUnserved && (await getBill(branchId, sessionId))?.status !== "paid") {
      const unserved = await listUnservedBatches(branchId, sessionId);
      if (unserved.length > 0) return { ok: false, error: "unserved", unserved, floor: await getStaffFloor(branchId) };
    }
    let outcome: { bill: ReturnType<typeof toBillView>; stale: boolean; alreadyPaid: boolean } | { error: ReturnType<typeof billError> | "nothingDue" };
    try {
      const r = await markBillPaid(branchId, sessionId, { method: b.method as PaymentMethod, expectedTotalCents: b.expectedTotalCents as number, paidBy: staff.id });
      if (r.ok) await completeReservation(branchId, sessionId);
      outcome = !r.ok && r.reason === "nothing_due" ? { error: "nothingDue" } : { bill: toBillView(r.bill), stale: !r.ok, alreadyPaid: r.ok && !r.changed };
    } catch (e) {
      outcome = { error: billError(e) };
    }
    const floor = await getStaffFloor(branchId);
    if ("error" in outcome) return { ok: false, error: outcome.error, floor };
    return outcome.stale ? { ok: false, error: "stale", bill: outcome.bill, floor } : { ok: true, bill: outcome.bill, floor, alreadyPaid: outcome.alreadyPaid };
  },
};

export async function POST(request: Request, ctx: RouteContext<"/api/branch/[branchId]/floor/[op]">) {
  const { branchId: raw, op } = await ctx.params;
  if (!Object.hasOwn(OPS, op)) return jsonResponse({ error: "not_found" }, 404);
  const branchId = Number(raw);
  return jsonPost(request, async (body) => {
    const staff = await getCurrentStaff();
    if (!staff) return jsonResponse({ error: "unauthorized" }, 401);
    if (!isDbId(branchId) || !canAccessBranch(staff, branchId)) return jsonResponse({ error: "forbidden" }, 403);
    return OPS[op]!(branchId, staff, (body ?? {}) as Body);
  });
}
