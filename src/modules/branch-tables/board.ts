// 桌态看板的数据：由「桌台 + 占用 + 桌台会话」推导四种桌态（纯函数，不读库）。
// 桌态不单独存，避免和真实占用漂移（ARCHITECTURE 第 5 节）。会话属于 qr-ordering 模块，
// 这里只接收最小的纯数据，由 qr-ordering 的 getFloor 把三方数据拼起来。
import type { LocalizedText } from "@/i18n/localized-text";
import type { BlockSource } from "./schema";

export const TABLE_STATES = ["free", "reserved", "dining", "cleaning"] as const;
export type TableState = (typeof TABLE_STATES)[number];

/** 预订开始前多久，桌子就显示为「已订」。更早的预订只在卡片上提示「几点有订座」，桌子仍算空桌。 */
export const RESERVED_LOOKAHEAD_MS = 60 * 60 * 1000;

/** 换桌时，新桌至少占到「现在 + 这么久」，避免挪过去马上被别人订走。 */
export const MIN_MOVE_MS = 30 * 60 * 1000;

// ---------- 输入（纯数据） ----------

export type BoardTable = {
  id: number;
  code: string;
  areaId: number;
  capacityMin: number;
  capacityMax: number;
  posX: number | null;
  posY: number | null;
};
export type BoardArea = { id: number; name: LocalizedText };
/** refId：占用的来源对象（预订占用 = 预订 id）。 */
export type BoardBlock = { id: number; tableId: number; source: BlockSource; start: Date; end: Date; refId?: number | null };
/** 还没清台的会话：open = 用餐中，closed = 已关台、等清台。 */
export type BoardSession = {
  id: number;
  tableId: number;
  status: "open" | "closed";
  partySize: number | null;
  openedAt: Date;
  closedAt: Date | null;
  blockId: number | null;
};

// ---------- 输出（可序列化：时间一律是毫秒时间戳，能直接走 JSON 和 server action） ----------

export type FloorSession = {
  id: number;
  partySize: number | null;
  openedAt: number;
  closedAt: number | null;
  /** 开台时占桌到几点（walk-in 的默认用餐时长）；占用已释放或查不到时为空。 */
  expectedEndAt: number | null;
};
/** 桌台上「下一个订座」的客人信息。branch-tables 不认识预订，由 reservation 模块的 getStaffFloor 补上。 */
export type FloorReservation = { id: number; guestName: string; partySize: number; startAt: number; /** 食客填的备注（D8），没有为 null。 */ note: string | null };
/** 关台 / 结账前还没出的厨房批次（D16）：第几次下单、几点下的、点了什么（多语言菜名，由界面按语种显示）。 */
export type UnservedBatch = { id: number; seq: number; createdAt: number; lines: { quantity: number; name: LocalizedText }[] };
/** 食客在桌边发的请求（D31）。 */
export type FloorRequestKind = "water" | "help" | "bill";
/** unserved：只有买单请求带，还没上桌的菜有几道。 */
export type FloorRequest = { id: number; kind: FloorRequestKind; createdAt: number; unserved?: number };
export type FloorTable = {
  id: number;
  code: string;
  areaId: number;
  capacityMin: number;
  capacityMax: number;
  /** 区域平面图上的格子位置（layout.ts）；没摆上图为 null。 */
  posX: number | null;
  posY: number | null;
  state: TableState;
  session: FloorSession | null;
  /** 最近一个还没结束的预订的开始时间（可能已经过了：客人迟到）。用餐中的桌也会给出，提醒「几点要翻台」。 */
  nextReservationAt: number | null;
  /** nextReservationAt 对应的预订 id（占用的 refId）；入座要用它。 */
  reservationId: number | null;
  /** 预订的客人信息：只有经 reservation 模块补充后才有。 */
  reservation?: FloorReservation | null;
  /** 当前这桌客人是从哪条预订入座的（用餐中的桌才有，经 reservation 模块补充）：看板上显示他们的备注（D8）。 */
  seated?: FloorReservation | null;
  /** 这桌还没处理的请求，由 qr-ordering 的 getFloor 补上。 */
  requests?: FloorRequest[];
};
export type Floor = { now: number; areas: BoardArea[]; tables: FloorTable[] };

/**
 * 推导桌态。优先级：用餐中 > 待清台 > 已订 > 空桌。
 * - 有 open 会话 → 用餐中；有 closed（已关台未清台）会话 → 待清台。
 * - 没有会话，且有 active 的预订占用 end > now 并且开始时间在 now + 1 小时之内（含已开始）→ 已订。
 * - 其余 → 空桌。walk-in 的占用只是会话的附属，不单独影响桌态；会话自己的占用也不算「下一个预订」。
 * 展示顺序：区域顺序 → 区域内按平面图位置（先行后列）→ 没摆上图的按桌号。没有桌台的区域不出现。
 */
export function deriveFloor(input: {
  areas: BoardArea[];
  tables: BoardTable[];
  blocks: BoardBlock[];
  sessions: BoardSession[];
  now: Date;
}): Floor {
  const now = input.now.getTime();
  const sessionOf = new Map<number, BoardSession>();
  for (const s of input.sessions) {
    const prev = sessionOf.get(s.tableId);
    if (!prev || (prev.status === "closed" && s.status === "open")) sessionOf.set(s.tableId, s); // 正常每桌最多一个，防御一下
  }
  const ownBlocks = new Set(input.sessions.flatMap((s) => (s.blockId === null ? [] : [s.blockId])));
  const endOf = new Map(input.blocks.map((b) => [b.id, b.end.getTime()]));

  // 每桌最早的、还没结束的预订开始时间
  const nextReservation = new Map<number, { start: number; refId: number | null }>();
  for (const b of input.blocks) {
    if (b.source !== "reservation" || ownBlocks.has(b.id) || b.end.getTime() <= now) continue;
    const start = b.start.getTime();
    const prev = nextReservation.get(b.tableId);
    if (prev === undefined || start < prev.start) nextReservation.set(b.tableId, { start, refId: b.refId ?? null });
  }

  const areaIndex = new Map(input.areas.map((a, i) => [a.id, i]));
  const byPlan = (a: BoardTable, b: BoardTable) =>
    (areaIndex.get(a.areaId) ?? 0) - (areaIndex.get(b.areaId) ?? 0) ||
    (a.posY ?? Infinity) - (b.posY ?? Infinity) ||
    (a.posX ?? Infinity) - (b.posX ?? Infinity) ||
    a.code.localeCompare(b.code, "en", { numeric: true });

  const tables = [...input.tables].filter((t) => areaIndex.has(t.areaId)).sort(byPlan).map((t): FloorTable => {
    const s = sessionOf.get(t.id) ?? null;
    const nextRes = nextReservation.get(t.id) ?? null;
    const next = nextRes?.start ?? null;
    const state: TableState = s
      ? s.status === "open"
        ? "dining"
        : "cleaning"
      : next !== null && next <= now + RESERVED_LOOKAHEAD_MS
        ? "reserved"
        : "free";
    return {
      id: t.id,
      code: t.code,
      areaId: t.areaId,
      capacityMin: t.capacityMin,
      capacityMax: t.capacityMax,
      posX: t.posX,
      posY: t.posY,
      state,
      session: s && {
        id: s.id,
        partySize: s.partySize,
        openedAt: s.openedAt.getTime(),
        closedAt: s.closedAt?.getTime() ?? null,
        expectedEndAt: s.blockId === null ? null : (endOf.get(s.blockId) ?? null),
      },
      nextReservationAt: next,
      reservationId: nextRes?.refId ?? null,
    };
  });

  const used = new Set(tables.map((t) => t.areaId));
  return { now, areas: input.areas.filter((a) => used.has(a.id)), tables };
}

/** 容量文字：4 或 2–4。 */
export const seatsLabel = (t: { capacityMin: number; capacityMax: number }) =>
  t.capacityMin === t.capacityMax ? String(t.capacityMax) : `${t.capacityMin}–${t.capacityMax}`;

export const countByState = (tables: readonly FloorTable[]): Record<TableState, number> => {
  const counts = { free: 0, reserved: 0, dining: 0, cleaning: 0 };
  for (const t of tables) counts[t.state]++;
  return counts;
};

// ---------- 乐观更新：点了按钮先在界面上改，服务端回来再用真实数据覆盖（失败则整体回滚） ----------
// 都返回新对象，不改入参。找不到桌台时原样返回。

const patch = (floor: Floor, id: number, f: (t: FloorTable) => FloorTable): Floor => ({
  ...floor,
  tables: floor.tables.map((t) => (t.id === id ? f(t) : t)),
});

/** 临时会话 id（负数）：服务端的真实 id 回来之前，界面不会拿它去调接口（按钮在请求期间是禁用的）。 */
export const OPTIMISTIC_SESSION_ID = -1;

export const applyOpen = (floor: Floor, tableId: number, partySize: number | null, durationMinutes: number): Floor =>
  patch(floor, tableId, (t) => ({
    ...t,
    state: "dining",
    session: { id: OPTIMISTIC_SESSION_ID, partySize, openedAt: floor.now, closedAt: null, expectedEndAt: floor.now + durationMinutes * 60_000 },
  }));

/** 预订入座：桌变用餐中，人数取预订的人数。 */
export const applySeat = (floor: Floor, tableId: number): Floor =>
  patch(floor, tableId, (t) => ({
    ...t,
    seated: t.reservation ?? null,
    state: "dining",
    session: { id: OPTIMISTIC_SESSION_ID, partySize: t.reservation?.partySize ?? null, openedAt: floor.now, closedAt: null, expectedEndAt: null },
    nextReservationAt: null,
    reservationId: null,
    reservation: null,
  }));

/** 员工点「已处理」：这条请求从桌上拿掉。 */
export const applyResolve = (floor: Floor, tableId: number, requestId: number): Floor =>
  patch(floor, tableId, (t) => ({ ...t, requests: t.requests?.filter((r) => r.id !== requestId) }));

/** 「延长」每次加多少分钟（D9）。 */
export const EXTEND_MINUTES = 30;

/** 用餐超时：已过预计结束时间（占用到期）。没有预计结束时间（占用查不到）不算超时。 */
export const overtimeMinutes = (t: Pick<FloorTable, "state" | "session">, now: number): number | null =>
  t.state === "dining" && t.session?.expectedEndAt != null && now > t.session.expectedEndAt ? Math.floor((now - t.session.expectedEndAt) / 60_000) : null;

/** 延长用餐：预计结束时间 = max(原结束, 现在) + 30 分钟（服务端同样的算法）。没有预计结束时间的桌原样返回。 */
export const applyExtend = (floor: Floor, tableId: number, minutes = EXTEND_MINUTES): Floor =>
  patch(floor, tableId, (t) =>
    t.session?.expectedEndAt != null ? { ...t, session: { ...t.session, expectedEndAt: Math.max(t.session.expectedEndAt, floor.now) + minutes * 60_000 } } : t,
  );

export const applyClose = (floor: Floor, tableId: number): Floor =>
  patch(floor, tableId, (t) => (t.session ? { ...t, state: "cleaning", session: { ...t.session, closedAt: floor.now }, requests: [] } : t));

export const applyClear = (floor: Floor, tableId: number): Floor =>
  patch(floor, tableId, (t) => ({ ...t, state: t.nextReservationAt !== null && t.nextReservationAt <= floor.now + RESERVED_LOOKAHEAD_MS ? "reserved" : "free", session: null, requests: [] }));

export function applyMove(floor: Floor, fromId: number, toId: number): Floor {
  const from = floor.tables.find((t) => t.id === fromId);
  if (!from?.session || fromId === toId) return floor;
  const session = from.session;
  return patch(applyClear(floor, fromId), toId, (t) => ({ ...t, state: "dining", session, requests: from.requests }));
}

// ---------- 看板上的操作（界面 ↔ /api/branch/<id>/floor/<op> 之间传递，只含可序列化数据） ----------

/** unpaid：关台被拒——这桌下过单但没付款（要走结账，或由经理选择「不收款关台」）。 */
export type FloorActionError = "invalid" | "inUse" | "booked" | "tooLong" | "notFound" | "badState" | "reservation" | "unpaid" | "unserved";

/**
 * 无论成功失败都带回最新的桌态，界面直接用它覆盖乐观更新的结果。
 * inUse：桌上已有会话，是用餐中还是待清台；booked：冲突占用的开始时间（毫秒，未知为 null）。
 */
export type FloorActionResult =
  | { ok: true; floor: Floor }
  /** reason：预订入座被拒的具体原因（error = "reservation" 时），取值见 reservation 模块的 ManageReason。 */
  | { ok: false; error: FloorActionError; inUse?: "dining" | "cleaning"; startsAt?: number | null; reason?: string; /** unserved：还没出的批次（D16）。 */ unserved?: UnservedBatch[]; floor: Floor };

export type FloorActions = {
  /** 预订入座：采用预订已有的占用开台。 */
  seat: (reservationId: number) => Promise<FloorActionResult>;
  /** requestKey：同一次开台重发带同一个，服务端认得出（M13）。 */
  open: (tableId: number, input: { partySize: number | null; durationMinutes: number }, requestKey: string) => Promise<FloorActionResult>;
  /** fromTableId：员工看到的原桌，会话已经不在那张桌上时不动。 */
  move: (sessionId: number, toTableId: number, fromTableId: number) => Promise<FloorActionResult>;
  /** force：经理确认「不收款关台」（服务端再校验角色，普通店员传了也无效）。confirmUnserved：确认「还有没出的菜也关台」（D16）。 */
  close: (sessionId: number, force?: boolean, confirmUnserved?: boolean) => Promise<FloorActionResult>;
  /** 延长用餐 30 分钟（D9）；撞上后面的订座时返回 booked，超过占用上限返回 tooLong。expectedEndAt 对不上时不再延长。 */
  extend: (sessionId: number, expectedEndAt: number) => Promise<FloorActionResult>;
  clear: (sessionId: number) => Promise<FloorActionResult>;
  /** 食客的请求标为已处理（D31）。 */
  resolve: (requestId: number) => Promise<FloorActionResult>;
};
