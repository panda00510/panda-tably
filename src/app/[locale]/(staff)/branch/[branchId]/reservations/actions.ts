"use server";

import { z, ZodError } from "zod";
import { dateInput, dbId } from "@/lib/input";
import { requireBranchAccess } from "@/modules/auth";
import {
  addToWaitlist,
  cancelReservation,
  changeReservationTable,
  changeReservationTime,
  createReservationByStaff,
  getBranchAvailability,
  getRescheduleSlots,
  getStaffBookingSlots,
  getTableOptions,
  getWaitlist,
  leaveWaitlist,
  listReservationsOnDate,
  markNoShow,
  reservationEditInput,
  seatFromWaitlist,
  seatReservation,
  updateReservationDetails,
  waitInput,
  type ManageActionResult,
  type ManageResult,
  type ReservationEdit,
  type StaffBookingInput,
  type StaffBookingResult,
  type TableOption,
  type WaitInput,
  type WaitReason,
  type WaitResult,
  findCodeByIdempotencyKey,
  getReservationByPublicCode,
} from "@/modules/reservation";

// 预订管理的操作。server action 可被任何页面调用，所以每个都自己查权限：本店所有员工都能做（和开台、估清一样）。
// 入参来自浏览器，不可信：id、日期、时间在这里用 zod 先拦，门店范围由 service 按 branchId 限定（别店的预订一律「不存在」）。
// 无论成败都带回 date 当天最新的列表，界面直接用它覆盖乐观更新的结果。

const idInput = dbId;
const tableInput = dbId;
const instantInput = z.number().int().min(0).max(Date.UTC(3000, 0, 1));

async function respond(branchId: number, date: unknown, result: ManageResult | "invalid"): Promise<ManageActionResult> {
  const day = dateInput.safeParse(date);
  const rows = day.success ? await listReservationsOnDate(branchId, day.data) : [];
  if (result === "invalid") return { ok: false, reason: "invalid", rows };
  if (result.ok) return { ok: true, rows };
  switch (result.reason) {
    case "slot_taken":
      return { ok: false, reason: result.reason, alternatives: result.alternatives.map((d) => d.getTime()), rows };
    case "table_in_use":
      return { ok: false, reason: result.reason, tableState: result.state, rows };
    case "too_early":
      return { ok: false, reason: result.reason, opensAt: result.opensAt.getTime(), rows };
    default:
      return { ok: false, reason: result.reason, rows };
  }
}

export async function seatAction(branchId: number, date: string, id: number) {
  const staff = await requireBranchAccess(branchId);
  const ok = idInput.safeParse(id);
  return respond(branchId, date, ok.success ? await seatReservation(branchId, ok.data, { openedBy: staff.id }) : "invalid");
}

export async function changeTimeAction(branchId: number, date: string, id: number, startAt: number) {
  await requireBranchAccess(branchId);
  const ok = z.object({ id: idInput, startAt: instantInput }).safeParse({ id, startAt });
  return respond(branchId, date, ok.success ? await changeReservationTime(branchId, ok.data.id, new Date(ok.data.startAt)) : "invalid");
}

export async function changeTableAction(branchId: number, date: string, id: number, tableId: number) {
  await requireBranchAccess(branchId);
  const ok = z.object({ id: idInput, tableId: tableInput }).safeParse({ id, tableId });
  return respond(branchId, date, ok.success ? await changeReservationTable(branchId, ok.data.id, ok.data.tableId) : "invalid");
}

export async function cancelAction(branchId: number, date: string, id: number) {
  await requireBranchAccess(branchId);
  const ok = idInput.safeParse(id);
  return respond(branchId, date, ok.success ? await cancelReservation(branchId, ok.data) : "invalid");
}

export async function noShowAction(branchId: number, date: string, id: number) {
  await requireBranchAccess(branchId);
  const ok = idInput.safeParse(id);
  return respond(branchId, date, ok.success ? await markNoShow(branchId, ok.data) : "invalid");
}

/** 改人数 / 姓名 / 电话 / 备注（D12）。字段格式的精确校验在 service 的 zod，这里只拦明显不合规的入参并返回 invalid。 */
export async function updateDetailsAction(branchId: number, date: string, id: number, details: ReservationEdit) {
  await requireBranchAccess(branchId);
  const ok = z.object({ id: idInput, details: reservationEditInput }).safeParse({ id, details });
  return respond(branchId, date, ok.success ? await updateReservationDetails(branchId, ok.data.id, details) : "invalid");
}

const staffBookingInput = z.object({
  startAt: instantInput,
  partySize: z.number(),
  guestName: z.string().max(200),
  phone: z.string().max(60),
  note: z.string().max(1000),
  locale: z.string().max(10),
  key: z.string().regex(/^[A-Za-z0-9_.-]{8,100}$/),
  previousKeys: z.array(z.string().regex(/^[A-Za-z0-9_.-]{8,100}$/)).max(20).optional(),
  tableId: tableInput.optional(),
});

/**
 * 员工代客订座（电话订座，D12）。和食客订座走同一个 createReservation（同样的选桌和排他约束防撞单），员工口径：
 * 不受最短提前量 / 最远天数 / 在线人数 / 手机号上限 / 限流约束。幂等键加 `staff:` 前缀，和食客的键各占各的命名空间，员工连点只订一次。
 * 无论成败都带回 date 当天最新的列表。
 */
export async function createReservationAction(branchId: number, date: string, input: StaffBookingInput): Promise<StaffBookingResult> {
  await requireBranchAccess(branchId);
  const day = dateInput.safeParse(date);
  const rowsNow = async () => (day.success ? listReservationsOnDate(branchId, day.data) : []);
  const parsed = staffBookingInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid", field: null, rows: await rowsNow() };
  const { key, previousKeys = [], startAt, ...rest } = parsed.data;
  // 上一次回信丢了：先按键回查，这次的键也查（内容没改的重发；那条之后可能被取消或改过期，不能交给 createReservation 的重放）。
  let dropped: { guestName: string; startAt: number } | null = null;
  for (const k of [key, ...previousKeys]) {
    const code = await findCodeByIdempotencyKey(branchId, `staff:${k}`);
    const made = code ? await getReservationByPublicCode(code) : null;
    if (!made) continue;
    const found = { guestName: made.guestName, startAt: made.startAt.getTime() };
    if (made.status === "cancelled" || made.status === "no_show") dropped = found;
    else return { ok: false, reason: "already_booked", ...found, rows: await rowsNow() };
  }
  if (dropped) return { ok: false, reason: "earlier_cancelled", ...dropped, rows: await rowsNow() };
  try {
    const r = await createReservationByStaff({ ...rest, branchId, startAt: new Date(startAt), idempotencyKey: `staff:${key}` });
    if (r.ok) return { ok: true, rows: await rowsNow() };
    if (r.reason === "slot_taken") return { ok: false, reason: "slot_taken", alternatives: r.alternatives.map((d) => d.getTime()), rows: await rowsNow() };
    // 员工口径下只会有 slot_unavailable / idempotency_conflict（后者 = 键被别的内容用过，等同不可订，让员工重开面板）
    return { ok: false, reason: "slot_unavailable", rows: await rowsNow() };
  } catch (e) {
    if (!(e instanceof ZodError)) throw e;
    const field = e.issues[0]?.path[0];
    return {
      ok: false,
      reason: "invalid",
      field: field === "phone" ? "phone" : field === "guestName" ? "name" : field === "note" ? "note" : field === "partySize" ? "party" : null,
      rows: await rowsNow(),
    };
  }
}

/** 代客订座面板：某天员工口径下某人数能订的起点（毫秒）。 */
export async function slotsForNewAction(branchId: number, date: string, partySize: number): Promise<number[]> {
  await requireBranchAccess(branchId);
  const ok = z.object({ date: dateInput, partySize: z.int().min(1).max(100) }).safeParse({ date, partySize });
  if (!ok.success) return [];
  return (await getStaffBookingSlots(branchId, ok.data.date, ok.data.partySize)).map((d) => d.getTime());
}

/** 改约面板：某天可改到的起点（毫秒）。 */
export async function slotsForAction(branchId: number, id: number, date: string): Promise<number[]> {
  await requireBranchAccess(branchId);
  const ok = z.object({ id: idInput, date: dateInput }).safeParse({ id, date });
  if (!ok.success) return [];
  return (await getRescheduleSlots(branchId, ok.data.id, ok.data.date)).map((d) => d.getTime());
}

/** 改桌面板：这条预订现在可以换到的桌。 */
export async function tablesForAction(branchId: number, id: number): Promise<TableOption[]> {
  await requireBranchAccess(branchId);
  const ok = idInput.safeParse(id);
  if (!ok.success) return [];
  return getTableOptions(branchId, ok.data);
}

/** 「到时间有没有位」：某营业日某人数员工口径下能订的起点（毫秒）。和新建订座同一套可订判断。 */
export async function roomAction(branchId: number, date: string, partySize: number): Promise<number[]> {
  await requireBranchAccess(branchId);
  const ok = z.object({ date: dateInput, partySize: z.int().min(1).max(100) }).safeParse({ date, partySize });
  if (!ok.success) return [];
  return (await getBranchAvailability(branchId, ok.data.date, ok.data.partySize, new Date(), { staff: true })).map((d) => d.getTime());
}

// ---------- 现场候位（D33） ----------

async function waitResult(branchId: number, outcome: { ok: true } | { ok: false; reason: WaitReason }): Promise<WaitResult> {
  const waitlist = await getWaitlist(branchId);
  return outcome.ok ? { ok: true, waitlist } : { ok: false, reason: outcome.reason, waitlist };
}

export async function addWaitAction(branchId: number, input: WaitInput) {
  await requireBranchAccess(branchId);
  const ok = waitInput.safeParse(input);
  const added = ok.success && (await addToWaitlist(branchId, input)).ok;
  // addToWaitlist 只在门店停业时回 ok: false；入参不对在上面就挡下了。
  return waitResult(branchId, added ? { ok: true } : { ok: false, reason: ok.success ? "branch_closed" : "invalid" });
}

export async function seatWaitAction(branchId: number, entryId: number, tableId: number, until: number | null) {
  const staff = await requireBranchAccess(branchId);
  const ok = z.object({ entryId: idInput, tableId: tableInput, until: instantInput.nullable() }).safeParse({ entryId, tableId, until });
  if (!ok.success) return waitResult(branchId, { ok: false, reason: "invalid" });
  return waitResult(branchId, await seatFromWaitlist(branchId, ok.data.entryId, ok.data.tableId, { until: ok.data.until, openedBy: staff.id }));
}

export async function leaveWaitAction(branchId: number, entryId: number) {
  await requireBranchAccess(branchId);
  const ok = idInput.safeParse(entryId);
  return waitResult(branchId, ok.success ? await leaveWaitlist(branchId, ok.data) : { ok: false, reason: "invalid" });
}
