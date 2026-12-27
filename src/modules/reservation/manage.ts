import { and, asc, eq, gt, gte, inArray, lt } from "drizzle-orm";
import { localize } from "@/i18n/localized-text";
import { routing, type Locale } from "@/i18n/routing";
import { isAnonymisedPhone } from "@/lib/anonymised";
import { textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { addDays, zonedParts } from "@/lib/time";
import {
  createBlock,
  extendBlockStart,
  getActiveBlockByRef,
  listAreas,
  listBlocks,
  listTables,
  lockTable,
  releaseBlock,
  TableNotFoundError,
  TableSlotTakenError,
  TableTooSmallError,
  updateTable,
  type Executor,
  type Floor,
  type FloorReservation,
} from "@/modules/branch-tables";
import { getBranch, isStillOpen, type Branch } from "@/modules/branches";
import { upsertMember } from "@/modules/members";
import { enqueueNotification } from "@/modules/notifications";
import { BlockNotUsableError, getFloor, listEndedSessionIds, openTable, TableInUseError } from "@/modules/qr-ordering";
import { nearestSlots } from "./availability";
import { businessDayRange } from "./business-day";
import { confirmationUrl, noteField, phoneField, type Reservation } from "./create";
import { z } from "zod";
import { EARLY_SEAT_MINUTES, type ManageReason, type ReservationView, type TableOption } from "./manage-types";
import { lockPhone, type Tx } from "./phone-lock";
import { reservations } from "./schema";
import { findBookableSlot, getBranchAvailability } from "./service";

/*
 * 预订管理（分店端，M3.5）。设计见 ARCHITECTURE 第 26 节。
 * - 预期内的拒绝都以 { ok: false, reason } 返回（server action 据此给员工提示），不抛错；入参不可信的地方由调用方的 zod 先拦。
 * - 每个改动都先 SELECT … FOR UPDATE 锁住预订行：两个员工同时改同一条预订会排队，后到的看到先到的结果（状态不对就 bad_state）。
 * - 占桌（table_blocks）和预订状态、通知在同一个事务里：要么全成功，要么全回滚。
 * - 依赖方向：reservation → qr-ordering → branch-tables。qr-ordering 不导入 reservation（入座通过 openTable 的 blockId 入口）。
 */

export type ManageResult =
  | { ok: true; reservation: Reservation; /** false = 已经是目标状态 / 目标时间，没有改动（重复点击、重试）。 */ changed: boolean }
  | { ok: false; reason: Exclude<ManageReason, "slot_taken" | "table_in_use" | "too_early" | "invalid"> }
  | { ok: false; reason: "slot_taken"; alternatives: Date[] }
  | { ok: false; reason: "table_in_use"; state: "dining" | "cleaning" }
  | { ok: false; reason: "too_early"; opensAt: Date };

const done = (reservation: Reservation, changed = true): ManageResult => ({ ok: true, reservation, changed });
const reject = (reason: Extract<ManageResult, { ok: false }>["reason"]) => ({ ok: false, reason }) as ManageResult;

const inBranch = (branchId: number) => and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.branchId, branchId));

/** 锁住一条预订（限定在本店内）；不存在或不是本店的返回 null。 */
async function lockReservation(tx: Executor, branchId: number, id: number): Promise<Reservation | null> {
  const [row] = await tx
    .select()
    .from(reservations)
    .where(and(inBranch(branchId), eq(reservations.id, id)))
    .for("update");
  return row ?? null;
}

/** 库里存着已下线的语种时回落默认语种（和通知渲染一致）。 */
const localeOf = (l: string): Locale => ((routing.locales as readonly string[]).includes(l) ? (l as Locale) : routing.defaultLocale);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 事务里没占到桌：抛它让整个改动回滚。 */
export class NoTableLeft extends Error {}

// ---------- 列表 ----------

/**
 * 本店开始时间落在 [from, to) 的预订，按开始时间升序，带上占的桌。
 * 桌来自预订名下的占用（含已释放的：取消 / 未到店 / 用餐结束后仍看得到原来的桌）；有 active 的取 active，否则取最近的一条。
 */
export async function listReservations(branchId: number, range: { from: Date; to: Date }): Promise<ReservationView[]> {
  const rows = await db
    .select()
    .from(reservations)
    .where(and(inBranch(branchId), gte(reservations.startAt, range.from), lt(reservations.startAt, range.to)))
    .orderBy(asc(reservations.startAt), asc(reservations.id));
  if (rows.length === 0) return [];

  const [blocks, tables] = await Promise.all([listBlocks(branchId, { start: range.from, end: range.to }, { includeReleased: true }), listTables(branchId)]);
  const code = new Map(tables.map((t) => [t.id, t.code]));
  const blockOf = new Map<number, (typeof blocks)[number]>();
  for (const b of blocks) {
    if (b.source !== "reservation" || b.refId === null) continue;
    const prev = blockOf.get(b.refId);
    if (!prev || (b.active && !prev.active) || (b.active === prev.active && b.id > prev.id)) blockOf.set(b.refId, b);
  }
  return rows.map((r) => {
    const block = blockOf.get(r.id);
    const tableCode = block && code.get(block.tableId);
    return {
      id: r.id,
      guestName: r.guestName,
      phone: r.phone,
      partySize: r.partySize,
      startAt: r.startAt.getTime(),
      endAt: r.endAt.getTime(),
      status: r.status,
      locale: r.locale,
      note: r.note,
      table: block && tableCode ? { id: block.tableId, code: tableCode } : null,
    };
  });
}

/** 某个营业日的预订（跨午夜那截算在开门那天，见 business-day.ts）。date 是 "YYYY-MM-DD"，门店不存在返回空。 */
export async function listReservationsOnDate(branchId: number, date: string): Promise<ReservationView[]> {
  const branch = await getBranch(branchId);
  if (!branch || !ISO_DATE.test(date)) return [];
  return listReservations(branchId, await businessDayRange(branch, date));
}

/**
 * 桌态看板（员工端）：在 qr-ordering 的 getFloor 之上，补上「下一个订座」的客人姓名和人数。
 * 放在 reservation 模块（而不是 qr-ordering）是依赖方向的要求：qr-ordering 不认识预订。
 */
export async function getStaffFloor(branchId: number, now = new Date()): Promise<Floor> {
  const floor = await getFloor(branchId, now);
  const ids = [...new Set(floor.tables.flatMap((t) => (t.reservationId === null ? [] : [t.reservationId])))];
  const rows = ids.length === 0 ? [] : await db
    .select({ id: reservations.id, guestName: reservations.guestName, partySize: reservations.partySize, startAt: reservations.startAt, status: reservations.status, note: reservations.note })
    .from(reservations)
    .where(and(inBranch(branchId), inArray(reservations.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  // 用餐中的桌：这桌客人是不是从预订入座的（reservations.session_id）——看板上要显示他们的备注。
  const sessionIds = floor.tables.flatMap((t) => (t.state === "dining" && t.session ? [t.session.id] : []));
  const seatedRows = sessionIds.length === 0 ? [] : await db
    .select({ id: reservations.id, guestName: reservations.guestName, partySize: reservations.partySize, startAt: reservations.startAt, note: reservations.note, sessionId: reservations.sessionId })
    .from(reservations)
    .where(and(inBranch(branchId), inArray(reservations.sessionId, sessionIds), eq(reservations.status, "seated")));
  const bySession = new Map(seatedRows.map((r) => [r.sessionId, r]));
  const view = (r: { id: number; guestName: string; partySize: number; startAt: Date; note: string | null }): FloorReservation => ({
    id: r.id,
    guestName: r.guestName,
    partySize: r.partySize,
    startAt: r.startAt.getTime(),
    note: r.note,
  });
  return {
    ...floor,
    tables: floor.tables.map((t) => {
      const r = t.reservationId === null ? undefined : byId.get(t.reservationId);
      // 状态不是 confirmed 的预订（理论上占用已释放，这里防御一下）不当作「待入座」。
      const reservation: FloorReservation | null = r?.status === "confirmed" ? view(r) : null;
      const seatedRow = t.session ? bySession.get(t.session.id) : undefined;
      return { ...t, reservation, seated: seatedRow ? view(seatedRow) : null };
    }),
  };
}

// ---------- 员工改预订信息（D12） ----------

/** 员工填的信息：入参不可信（server action 先 safeParse）。人数不受线上「最多几人」限制，只要 1–100 且找得到桌。 */
export const reservationDetailsInput = z.object({
  partySize: z.int().min(1).max(100),
  guestName: textInput().trim().min(1).max(80),
  phone: phoneField,
  note: noteField,
});
/** 员工改资料的入参：opened = 打开编辑面板时看到的值。 */
export const reservationEditInput = reservationDetailsInput.extend({ opened: reservationDetailsInput.optional() });

/**
 * 改人数 / 姓名 / 电话 / 备注（只有已确认、还没入座的预订可以改，别的状态 bad_state）。
 * - 人数变了：新人数坐得下现在的桌就原桌不动（人数变少永远如此）；坐不下就在**同一时段**里重新挑桌（容量最小优先、先占新桌再放旧桌，
 *   和改桌同一套保护：新桌被抢先占了就换下一张）；都挑不到 → `party_no_table`，整体回滚，预订原样。
 *   占桌的时间不变，所以不需要重新校验营业时间和提前量。
 * - 姓名 / 电话变了：会员按新号码 upsert（同一个事务）；原来那个号码的会员记录保留（那是历史）。不发通知（改的是客人资料，不是时间）。
 * - 什么都没变 → changed = false。
 * - 带了 opened：只写员工真改过的字段。没动过的保持现值——别的平板可能在这期间改过（比如刚加了过敏备注）。
 *   两边改了同一个字段，以后保存的为准。
 */
export async function updateReservationDetails(branchId: number, id: number, rawInput: unknown): Promise<ManageResult> {
  const { opened, ...next } = reservationEditInput.parse(rawInput);
  const tables = await listTables(branchId);
  try {
    return await db.transaction(async (tx) => {
      // 和订座、匿名化同一把手机号锁、同样的加锁顺序（手机号 → 预订行 → 桌台行）。锁的是最终落库、建会员用的号码：
      // 员工没动过电话就取现值（同事可能刚改过），不是打开面板时的旧号码。
      const [row0] = await tx.select({ phone: reservations.phone }).from(reservations).where(and(inBranch(branchId), eq(reservations.id, id)));
      if (row0) await lockPhone(tx, opened && next.phone === opened.phone ? row0.phone : next.phone);
      const r = await lockReservation(tx, branchId, id);
      if (!r) return reject("not_found");
      // 匿名化过的预订（D24）不再能改：改备注会把个人信息写回去。
      if (r.status !== "confirmed" || isAnonymisedPhone(r.phone)) return reject("bad_state");
      const pick = <K extends keyof typeof next>(k: K) => (opened && next[k] === opened[k] ? (r[k] as (typeof next)[K]) : next[k]);
      const input = { partySize: pick("partySize"), guestName: pick("guestName"), phone: pick("phone"), note: pick("note") };
      if (r.partySize === input.partySize && r.guestName === input.guestName && r.phone === input.phone && r.note === input.note) return done(r, false);

      if (r.partySize !== input.partySize) {
        const old = await getActiveBlockByRef(branchId, "reservation", id, tx);
        if (!old) return reject("no_table");
        const current = tables.find((t) => t.id === old.tableId);
        // 原桌要在锁下再确认一次：容量可能正在被改小。
        if (!current || current.capacityMax < input.partySize || !(await lockTable(tx, current.id, input.partySize))) {
          // 现在的桌坐不下：同一时段里挑别的桌（这条预订自己的占用不算占着）。
          const busy = new Set((await listBlocks(branchId, old.during, {}, tx)).filter((b) => b.id !== old.id).map((b) => b.tableId));
          const candidates = tables.filter((t) => t.capacityMax >= input.partySize && !busy.has(t.id)).sort((a, b) => a.capacityMax - b.capacityMax || a.id - b.id);
          let moved = false;
          for (const t of candidates) {
            try {
              await createBlock({ tableId: t.id, start: old.during.start, end: old.during.end, source: "reservation", refId: id }, tx, input.partySize);
              await releaseBlock(old.id, tx);
              moved = true;
              break;
            } catch (e) {
              if (!(e instanceof TableSlotTakenError || e instanceof TableNotFoundError)) throw e; // 被抢先占了（或刚被归档）：换下一张
            }
          }
          if (!moved) throw new NoTableLeft();
        }
      }
      const [row] = await tx
        .update(reservations)
        .set({ partySize: input.partySize, guestName: input.guestName, phone: input.phone, note: input.note })
        .where(eq(reservations.id, id))
        .returning();
      if (r.guestName !== input.guestName || r.phone !== input.phone) await upsertMember({ phone: input.phone, name: input.guestName, locale: r.locale, overwriteName: true }, tx); // 员工改的：以员工填的为准
      return done(row!);
    });
  } catch (e) {
    if (e instanceof NoTableLeft) return reject("party_no_table");
    throw e;
  }
}

// ---------- 取消 / 未到店 ----------

/**
 * 取消预订：confirmed → cancelled，释放占桌（时段马上可再订），并在同一个事务里把取消通知写进 outbox。
 * 已取消的重复调用原样返回（changed = false）。已入座、已完成、已标未到店的不能取消（bad_state）。
 * 预订开始时间已过的取消（迟到的客人打电话来取消）不再发通知。
 */
export async function cancelReservation(branchId: number, id: number, opts: { now?: Date; beforeStartOnly?: boolean } = {}): Promise<ManageResult> {
  const now = opts.now ?? new Date();
  const branch = await getBranch(branchId);
  return db.transaction(async (tx) => {
    const r = await lockReservation(tx, branchId, id);
    if (!r) return reject("not_found");
    if (r.status === "cancelled") return done(r, false);
    if (r.status !== "confirmed") return reject("bad_state");
    // 客人自助取消只到开始时间为止（D28）；员工不受限。和状态一起在行锁里看。
    if (opts.beforeStartOnly && now >= r.startAt) return reject("too_late");

    const block = await getActiveBlockByRef(branchId, "reservation", id, tx);
    if (block) await releaseBlock(block.id, tx);
    const [row] = await tx.update(reservations).set({ status: "cancelled" }).where(eq(reservations.id, id)).returning();

    if (branch && r.startAt > now) {
      await enqueueNotification(
        {
          channel: "whatsapp",
          recipient: r.phone,
          template: "reservation_cancelled",
          locale: r.locale,
          params: { guestName: r.guestName, branchName: localize(branch.name, localeOf(r.locale)), startAt: r.startAt.toISOString(), timeZone: branch.timezone },
          dedupeKey: `reservation:${r.id}:cancelled`,
        },
        tx,
      );
    }
    return done(row!);
  });
}

/**
 * 标记未到店：confirmed → no_show，释放占桌。预订开始时间之前不能标（not_started）；之后任何时候可以（「迟到」只是界面上的提示）。
 * 已是 no_show 的重复调用原样返回。不发通知。
 */
export async function markNoShow(branchId: number, id: number, opts: { now?: Date } = {}): Promise<ManageResult> {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    const r = await lockReservation(tx, branchId, id);
    if (!r) return reject("not_found");
    if (r.status === "no_show") return done(r, false);
    if (r.status !== "confirmed") return reject("bad_state");
    if (now < r.startAt) return reject("not_started");

    const block = await getActiveBlockByRef(branchId, "reservation", id, tx);
    if (block) await releaseBlock(block.id, tx);
    const [row] = await tx.update(reservations).set({ status: "no_show" }).where(eq(reservations.id, id)).returning();
    return done(row!);
  });
}

// ---------- 改桌 ----------

/**
 * 换桌（同一时段）：先在新桌占住同样的时段，成功后再释放旧桌的占用——新桌被占就整体回滚，旧桌原样。
 * 新桌必须在用、属于本店、坐得下（capacityMax ≥ 人数，不开例外：系统没有拼桌）。换到当前的桌是空操作。
 */
export async function changeReservationTable(branchId: number, id: number, tableId: number): Promise<ManageResult> {
  const target = (await listTables(branchId)).find((t) => t.id === tableId);
  if (!target) return reject("not_found");
  try {
    return await db.transaction(async (tx) => {
      const r = await lockReservation(tx, branchId, id);
      if (!r) return reject("not_found");
      if (r.status !== "confirmed") return reject("bad_state");
      if (target.capacityMax < r.partySize) return reject("table_too_small");
      const old = await getActiveBlockByRef(branchId, "reservation", id, tx);
      if (!old) return reject("no_table");
      if (old.tableId === tableId) return done(r, false);

      // 先占新桌（撞排他约束 = 被别的预订占着，整个事务回滚），再放旧桌。
      await createBlock({ tableId, start: old.during.start, end: old.during.end, source: "reservation", refId: id }, tx, r.partySize);
      await releaseBlock(old.id, tx);
      return done(r);
    });
  } catch (e) {
    if (e instanceof TableSlotTakenError) return reject("table_taken");
    if (e instanceof TableNotFoundError) return reject("not_found");
    throw e;
  }
}

/** 改桌面板的候选：坐得下、这条预订的时段里没有别的占用的桌（这条预订自己的占用不算），小桌在前。 */
export async function getTableOptions(branchId: number, id: number): Promise<TableOption[]> {
  const [r] = await db
    .select()
    .from(reservations)
    .where(and(inBranch(branchId), eq(reservations.id, id)));
  if (!r || r.status !== "confirmed") return [];
  const own = await getActiveBlockByRef(branchId, "reservation", id);
  if (!own) return [];
  const [tables, areas, blocks] = await Promise.all([listTables(branchId), listAreas(branchId), listBlocks(branchId, own.during)]);
  const busy = new Set(blocks.filter((b) => b.id !== own.id).map((b) => b.tableId));
  const areaName = new Map(areas.map((a) => [a.id, a.name]));
  return tables
    .filter((t) => t.id !== own.tableId && t.capacityMax >= r.partySize && !busy.has(t.id))
    .sort((a, b) => a.capacityMax - b.capacityMax || a.code.localeCompare(b.code, "en", { numeric: true }))
    .map((t) => ({ id: t.id, code: t.code, capacityMax: t.capacityMax, areaName: areaName.get(t.areaId) ?? {} }));
}

/**
 * 事务里把一条**已经锁住**的预订挪到新时段：占新时段、放旧占用、改预订行、写改约通知。员工改时间和客人自助改时间（guest.ts）共用。
 * 候选桌：原桌排第一，其余坐得下的小桌优先。都占不到抛 NoTableLeft，让整个事务回滚（旧占用原样）。
 */
export async function moveReservation(
  tx: Tx,
  r: Reservation,
  to: {
    branch: Branch;
    tables: { id: number; capacityMax: number }[];
    startAt: Date;
    durationMs: number;
    turnoverMs: number;
    /** 只有客人自助改时间才传：改完后的累计次数。 */
    guestChanges?: number;
  },
): Promise<Reservation> {
  const { branch, startAt, guestChanges } = to;
  const endAt = new Date(startAt.getTime() + to.durationMs);
  const blockEnd = new Date(endAt.getTime() + to.turnoverMs);
  const old = await getActiveBlockByRef(r.branchId, "reservation", r.id, tx);

  const busy = new Set(
    (await listBlocks(r.branchId, { start: startAt, end: blockEnd }, {}, tx)).filter((b) => !(b.source === "reservation" && b.refId === r.id)).map((b) => b.tableId),
  );
  // 原桌排第一（客人和服务员都已经知道是哪张桌），其余容量小的优先。
  const candidates = to.tables
    .filter((t) => t.capacityMax >= r.partySize && !busy.has(t.id))
    .sort((a, b) => Number(b.id === old?.tableId) - Number(a.id === old?.tableId) || a.capacityMax - b.capacityMax || a.id - b.id);

  let taken: { id: number } | null = null; // 新占用
  for (const table of candidates) {
    try {
      if (old && table.id === old.tableId) {
        taken = await tx.transaction(async (sp) => {
          await releaseBlock(old.id, sp);
          return createBlock({ tableId: table.id, start: startAt, end: blockEnd, source: "reservation", refId: r.id }, sp, r.partySize);
        });
      } else {
        taken = await createBlock({ tableId: table.id, start: startAt, end: blockEnd, source: "reservation", refId: r.id }, tx, r.partySize);
        if (old) await releaseBlock(old.id, tx);
      }
      break;
    } catch (e) {
      if (!(e instanceof TableSlotTakenError || e instanceof TableNotFoundError)) throw e; // 被别人抢先占了（或桌刚被归档）：换下一张
    }
  }
  if (taken === null) throw new NoTableLeft();

  const [row] = await tx
    .update(reservations)
    .set({ startAt, endAt, ...(guestChanges !== undefined && { guestChanges }) })
    .where(eq(reservations.id, r.id))
    .returning();
  await enqueueNotification(
    {
      channel: "whatsapp",
      recipient: r.phone,
      template: "reservation_rescheduled",
      locale: r.locale,
      params: {
        guestName: r.guestName,
        branchName: localize(branch.name, localeOf(r.locale)),
        startAt: startAt.toISOString(),
        timeZone: branch.timezone,
        partySize: r.partySize,
        confirmUrl: confirmationUrl(r.publicCode),
      },
      // 每次真的挪动都要发（来回改 A→B→A→B 时第二次到 B 也要）：用这次新建的占用区分。没挪动的在调用方就返回了，走不到这里。
      dedupeKey: `reservation:${r.id}:rescheduled:${taken.id}`,
    },
    tx,
  );
  return row!;
}

// ---------- 改时间 ----------

/**
 * 改约面板：门店本地**自然日**（和列表同一口径）里可改到的起点，这条预订自己的占用当作空的，员工口径（见 service.ts 的 staffRules）。
 * 跨午夜营业时，周五晚的 00:30 属于周五这个营业日、却在周六的自然日里：所以取「当天」和「前一天」两个营业日的时间格，再只留落在这个自然日里的。
 */
export async function getRescheduleSlots(branchId: number, id: number, date: string, now = new Date()): Promise<Date[]> {
  const [r] = await db
    .select()
    .from(reservations)
    .where(and(inBranch(branchId), eq(reservations.id, id)));
  if (!r || r.status !== "confirmed") return [];
  return staffSlotsOnLocalDay(branchId, date, r.partySize, now, { ignoreReservationId: id, durationMinutes: minutesOf(r) });
}

/** 这条预订的用餐时长（分钟）。员工和客人改时间都沿用它。 */
export const minutesOf = (r: { startAt: Date; endAt: Date }) => (r.endAt.getTime() - r.startAt.getTime()) / 60_000;

/**
 * 员工口径下，门店本地自然日 date 里某人数能订的起点（取当天和前一个营业日两份，只留落在这个自然日里的；见 getRescheduleSlots）。
 * 员工代客订座（D12）的时间选择用它；改约面板用同一个函数。
 */
export async function getStaffBookingSlots(branchId: number, date: string, partySize: number, now = new Date()): Promise<Date[]> {
  return staffSlotsOnLocalDay(branchId, date, partySize, now);
}

async function staffSlotsOnLocalDay(
  branchId: number,
  date: string,
  partySize: number,
  now: Date,
  extra: { ignoreReservationId?: number; durationMinutes?: number } = {},
): Promise<Date[]> {
  const branch = await getBranch(branchId);
  if (!branch || !ISO_DATE.test(date)) return [];
  const opts = { staff: true, ...extra };
  const [today, yesterday] = await Promise.all([
    getBranchAvailability(branchId, date, partySize, now, opts),
    getBranchAvailability(branchId, addDays(date, -1), partySize, now, opts),
  ]);
  const seen = new Set<number>();
  return [...yesterday, ...today]
    .filter((s) => zonedParts(s, branch.timezone).date === date && !seen.has(s.getTime()) && seen.add(s.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
}

/**
 * 改时间：先占新时段，再放旧的，全在一个事务里。
 * - 新起点必须是合规的可订起点（营业时间、时段格、够坐的桌，员工口径不受最短提前量 / 最远天数限制），且不早于现在，否则 slot_unavailable。
 * - 候选桌：先试原来的桌，再试其他坐得下的桌（小桌优先）。原桌的新旧时段可能互相重叠（往后挪 30 分钟），
 *   所以对原桌是「放旧占用 + 占新时段」放在一个保存点里，新时段被占就回到原样；其他桌是先占新、成功后再放旧。
 * - 都占不到 → 整个事务回滚，返回 slot_taken 和附近仍可订的起点（把这条预订自己的占用当作空的）。
 * - 用餐时长沿用预订原来的（规则之后再改不影响已有预订），占桌长度另加现在的清台缓冲。
 * - 同事务写「改约通知」（新时间）。新旧时间相同是空操作。
 */
export async function changeReservationTime(branchId: number, id: number, newStartAt: Date, opts: { now?: Date } = {}): Promise<ManageResult> {
  const now = opts.now ?? new Date();
  const branch = await getBranch(branchId);
  if (!branch?.isActive) return reject("branch_closed");

  const before = await db.select().from(reservations).where(and(inBranch(branchId), eq(reservations.id, id)));
  const r0 = before[0];
  if (!r0) return reject("not_found");
  if (r0.status !== "confirmed") return reject("bad_state");
  if (r0.startAt.getTime() === newStartAt.getTime()) return done(r0, false);

  const durationMinutes = minutesOf(r0);
  const found = await findBookableSlot(branchId, branch.timezone, newStartAt, r0.partySize, now, { staff: true, durationMinutes });
  if (!found) return reject("slot_unavailable");
  const { date, ctx } = found;
  const turnoverMs = ctx.rules.turnoverMinutes * 60_000;

  try {
    return await db.transaction(async (tx) => {
      // 和匿名化排队（手机号 → 预订行）：改到将来就是进行中的预订，不能同时被清掉姓名和号码。
      await lockPhone(tx, r0.phone);
      const r = await lockReservation(tx, branchId, id);
      if (!r) return reject("not_found");
      if (r.status !== "confirmed" || isAnonymisedPhone(r.phone)) return reject("bad_state");
      if (r.startAt.getTime() === newStartAt.getTime()) return done(r, false); // 排队期间另一位员工已经改成了这个时间

      const endAt = new Date(newStartAt.getTime() + (r.endAt.getTime() - r.startAt.getTime()));
      if (!(await isStillOpen(tx, branchId, date, { start: newStartAt, end: endAt }))) return reject("slot_unavailable");

      return done(
        await moveReservation(tx, r, {
          branch,
          tables: ctx.tables,
          startAt: newStartAt,
          durationMs: r.endAt.getTime() - r.startAt.getTime(),
          turnoverMs,
        }),
      );
    });
  } catch (e) {
    if (!(e instanceof NoTableLeft)) throw e;
    const next = await getBranchAvailability(branchId, date, r0.partySize, now, { staff: true, ignoreReservationId: id, durationMinutes });
    return { ok: false, reason: "slot_taken", alternatives: nearestSlots(next, newStartAt) };
  }
}

// ---------- 入座 ----------

/**
 * 到店入座：confirmed → seated，并用预订已有的占用开台（openTable 的 blockId 入口：不新建 walk-in 占用，桌态立刻是用餐中）。
 * 会话、预订状态在同一个事务里；桌上还有客人没走（或还没清台）→ table_in_use，整体回滚，预订仍是 confirmed。
 *
 * 时间规则（默认假设，数字在 manage-types.ts）：
 * - 最早提前 EARLY_SEAT_MINUTES（60 分钟）入座，更早 → too_early（改约或换桌）。提前入座时，
 *   如果这张桌在「现在 → 预订开始」之间还被别的预订占着，会和那位客人撞桌，拒绝（table_taken）。
 * - 迟到不限制，直到预订的用餐时段结束（end_at）；之后 → too_late（标未到店，或按散客开台）。
 *   迟到入座不顺延：占用仍到原来的结束时间，所以后面的预订不会被挤。
 * - 「到店」和「入座」合成一步：系统没有单独的「已到店、等位」状态，到了就入座。
 * 已入座的重复调用原样返回（changed = false）。
 */
export async function seatReservation(branchId: number, id: number, opts: { now?: Date; openedBy?: number | null } = {}): Promise<ManageResult> {
  const now = opts.now ?? new Date();
  try {
    return await db.transaction(async (tx) => {
      const r = await lockReservation(tx, branchId, id);
      if (!r) return reject("not_found");
      if (r.status === "seated") return done(r, false);
      if (r.status !== "confirmed") return reject("bad_state");
      const opensAt = new Date(r.startAt.getTime() - EARLY_SEAT_MINUTES * 60_000);
      if (now < opensAt) return { ok: false, reason: "too_early", opensAt };
      if (now >= r.endAt) return reject("too_late");

      const block = await getActiveBlockByRef(branchId, "reservation", id, tx);
      if (!block) return reject("no_table");
      // 提前入座：占用从这一刻算起，[现在, 原开始时间) 这段别人也订不进来。空档里已经有别人的占用（排他约束拒绝）就不能入座。
      if (now < block.during.start && !(await extendBlockStart(branchId, block.id, now, tx))) return reject("no_table");

      const session = await openTable(branchId, { tableId: block.tableId, blockId: block.id, partySize: r.partySize, openedBy: opts.openedBy ?? null }, now, tx);
      const [row] = await tx.update(reservations).set({ status: "seated", sessionId: session.id }).where(eq(reservations.id, id)).returning();
      return done(row!);
    });
  } catch (e) {
    if (e instanceof TableInUseError) return { ok: false, reason: "table_in_use", state: e.state };
    if (e instanceof TableSlotTakenError) return reject("table_taken");
    if (e instanceof TableNotFoundError || e instanceof BlockNotUsableError) return reject("no_table");
    throw e;
  }
}

/**
 * 关台时调用：把这个会话对应的已入座预订标为已完成。没有对应的预订（散客）或已不是 seated 就什么也不做，可重复调用。
 * 谁关台谁调：看板的关台操作（app 层 server action）和以后 M4.6 结账完成都要调它——qr-ordering 不能反过来导入 reservation。
 */
export async function completeReservationForSession(branchId: number, sessionId: number): Promise<void> {
  await db
    .update(reservations)
    .set({ status: "completed" })
    .where(and(inBranch(branchId), eq(reservations.sessionId, sessionId), eq(reservations.status, "seated")));
}

/**
 * 补扫（通知 worker 每小时调用）：关台后两次「标为已完成」都失败的预订会一直停在 seated。
 * 把会话已经不在用餐的 seated 预订标为 completed；只改状态、不发通知，可重复执行。返回改了几条。
 * branchId 只处理一家店（测试用：测试库各文件共享）；worker 不传。
 */
export async function completeEndedSeatedReservations(branchId?: number): Promise<number> {
  const seated = and(
    eq(reservations.brandId, CURRENT_BRAND_ID),
    eq(reservations.status, "seated"),
    branchId === undefined ? undefined : eq(reservations.branchId, branchId),
  );
  const rows = await db.select({ sessionId: reservations.sessionId }).from(reservations).where(seated);
  const ended = await listEndedSessionIds(rows.flatMap((r) => (r.sessionId === null ? [] : [r.sessionId])));
  if (ended.length === 0) return 0;
  const done = await db
    .update(reservations)
    .set({ status: "completed" })
    .where(and(seated, inArray(reservations.sessionId, ended)))
    .returning({ id: reservations.id });
  return done.length;
}

/**
 * 改桌号、区域、容量（D45）：最多人数改小时，这张桌上还有没结束、人数超过新容量的预订（含已入座的）就不保存。
 * 在 updateTable 锁住桌台行的事务里查：订座占桌要锁同一行，查过之后不会再插进来。
 */
export function updateTableGuarded(branchId: number, id: number, input: Parameters<typeof updateTable>[2], now = new Date()) {
  return updateTable(branchId, id, input, {
    beforeShrink: async (tx, capacityMax) => {
      // 还占着这张桌的预订占用（取消、未到店、关台时已释放）。
      const blocks = (await listBlocks(branchId, { start: new Date(0), end: new Date("9999-01-01") }, {}, tx)).filter((b) => b.tableId === id && b.source === "reservation" && b.refId !== null);
      if (blocks.length === 0) return;
      const rows = await tx
        .select({ id: reservations.id, status: reservations.status, startAt: reservations.startAt })
        .from(reservations)
        .where(and(inBranch(branchId), inArray(reservations.id, blocks.map((b) => b.refId!)), inArray(reservations.status, ["confirmed", "seated"]), gt(reservations.partySize, capacityMax)))
        .orderBy(asc(reservations.startAt));
      // 坐着的不管超没超时都算；没入座的，过了时段的（忘了标未到店）不算。
      const over = rows.filter((r) => r.status === "seated" || blocks.some((b) => b.refId === r.id && b.during.end > now));
      if (over.length > 0) throw new TableTooSmallError(over.length, over[0]!.startAt);
    },
  });
}
