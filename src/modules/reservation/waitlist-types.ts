// 现场候位（D33）的共享类型和纯函数。不碰数据库，客户端组件可以相对路径直接导入。
import type { Floor } from "@/modules/branch-tables";
import type { WaitStatus } from "./schema";

/** 空档不到这么久的桌（马上有订座）不给散客坐。 */
export const MIN_WALK_IN_MINUTES = 30;
/** 超时 / 待清台的桌，估时至少按这么久。 */
const MIN_TURN_MINUTES = 5;

export type WaitEntry = {
  id: number;
  name: string;
  partySize: number;
  phone: string | null;
  note: string | null;
  status: WaitStatus;
  createdAt: number;
  closedAt: number | null;
  quotedMinutes: number | null;
  tableCode: string | null;
};

/** 候位视角下的一张桌。 */
export type WaitTable = {
  id: number;
  code: string;
  capacityMax: number;
  /** 现在就能坐。 */
  free: boolean;
  /** 能坐但之后有订座：只能坐到这个时间（毫秒）；没有订座为 null。 */
  until: number | null;
  /** 估计还要几分钟才能坐（能坐 = 0）；估不出（查不到预计结束时间）为 null。 */
  inMinutes: number | null;
};

export type Waitlist = { entries: WaitEntry[]; tables: WaitTable[] };

/** 由桌态推出每张桌现在能不能接散客、不能的话大概还要多久。 */
export function tableOutlook(floor: Floor, rules: { durationMinutes: number; turnoverMinutes: number }): WaitTable[] {
  const { now } = floor;
  const minute = 60_000;
  const turnover = Math.max(rules.turnoverMinutes, MIN_TURN_MINUTES) * minute;
  return floor.tables.map((t) => {
    // 这张桌上的客人（或清台）结束后最早什么时候能接下一拨
    const readyAt =
      t.state === "dining" ? (t.session?.expectedEndAt == null ? null : Math.max(t.session.expectedEndAt, now) + turnover) : t.state === "cleaning" ? now + turnover : now;
    const booking = t.nextReservationAt;
    const squeezed = readyAt !== null && booking !== null && booking - readyAt < MIN_WALK_IN_MINUTES * minute;
    // 订座挡着：要等订座那拨吃完
    const at = squeezed ? Math.max(readyAt, booking + rules.durationMinutes * minute + turnover) : readyAt;
    const free = (t.state === "free" || t.state === "reserved") && !squeezed;
    return {
      id: t.id,
      code: t.code,
      capacityMax: t.capacityMax,
      free,
      until: free && booking !== null && booking - now < rules.durationMinutes * minute ? booking : null,
      inMinutes: at === null ? null : Math.ceil((at - now) / minute),
    };
  });
}

/** 给这拨人能坐的桌里挑：能坐整餐的优先，再按桌子从小到大。 */
export const fittingFree = (tables: readonly WaitTable[], partySize: number): WaitTable[] =>
  tables
    .filter((t) => t.free && t.capacityMax >= partySize)
    .sort((a, b) => Number(a.until !== null) - Number(b.until !== null) || a.capacityMax - b.capacityMax || a.code.localeCompare(b.code, "en", { numeric: true }));

/** 有空桌时哪一组可以坐：等得最久的先挑，一张桌只推荐一次。返回 候位 id → 桌。 */
export function suggestSeats(waiting: readonly Pick<WaitEntry, "id" | "partySize" | "createdAt">[], tables: readonly WaitTable[]): Map<number, WaitTable> {
  const taken = new Set<number>();
  const out = new Map<number, WaitTable>();
  for (const e of [...waiting].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)) {
    const table = fittingFree(tables, e.partySize).find((t) => !taken.has(t.id));
    if (table) {
      taken.add(table.id);
      out.set(e.id, table);
    }
  }
  return out;
}

export type Quote = { kind: "minutes"; minutes: number } | { kind: "unknown" } | { kind: "tooBig"; largest: number };

/**
 * 预计等待（只是估计）：排在前面的每一组各占走一张最早空出来的合适的桌，新的一组拿剩下里最早的。
 * ponytail: 每张桌只算一轮翻台，前面排得比桌多时就说估不出。要更准再按翻台轮次模拟。
 */
export function quoteWait(partySize: number, ahead: readonly Pick<WaitEntry, "partySize" | "createdAt">[], tables: readonly WaitTable[]): Quote {
  if (!tables.some((t) => t.capacityMax >= partySize)) return { kind: "tooBig", largest: Math.max(0, ...tables.map((t) => t.capacityMax)) };
  const pool = tables.filter((t): t is WaitTable & { inMinutes: number } => t.inMinutes !== null).sort((a, b) => a.inMinutes - b.inMinutes || a.capacityMax - b.capacityMax);
  for (const e of [...ahead].sort((a, b) => a.createdAt - b.createdAt)) {
    const i = pool.findIndex((t) => t.capacityMax >= e.partySize);
    if (i >= 0) pool.splice(i, 1);
  }
  const next = pool.find((t) => t.capacityMax >= partySize);
  return next ? { kind: "minutes", minutes: Math.ceil(next.inMinutes / 5) * 5 } : { kind: "unknown" };
}

// ---------- 员工操作 ----------

export type WaitInput = { name: string; partySize: number; phone: string; note: string; key: string };

export type WaitReason =
  /** 别的设备已经安排入座 / 标记离开。 */
  | "bad_state"
  | "not_found"
  | "table_too_small"
  /** 桌上还有客人没走或没清台。 */
  | "table_in_use"
  /** 这张桌刚被订走。 */
  | "table_booked"
  /** 本店已停业，不能登记候位。 */
  | "branch_closed"
  | "invalid";

export type WaitResult = { ok: true; waitlist: Waitlist } | { ok: false; reason: WaitReason; waitlist: Waitlist };

export type WaitlistActions = {
  add: (input: WaitInput) => Promise<WaitResult>;
  /** until：界面上显示的「最晚坐到」时间；null = 按默认用餐时长。 */
  seat: (entryId: number, tableId: number, until: number | null) => Promise<WaitResult>;
  leave: (entryId: number) => Promise<WaitResult>;
};
