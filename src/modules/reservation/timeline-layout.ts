// 时间轴和「到时间有没有位」的类型与纯函数。一切按瞬间（毫秒）计算，时区只在画刻度和显示时用。
import type { LocalizedText } from "@/i18n/localized-text";
import { zonedParts } from "@/lib/time";
import type { ReservationView } from "./manage-types";

export type Span = { start: number; end: number };

export type TimelineSession = Span & {
  id: number;
  tableId: number;
  partySize: number | null;
  /** 从哪条预订入座的；散客为 null。 */
  reservationId: number | null;
  /** 已关台、等清台。 */
  closed: boolean;
};

export type Timeline = {
  /** 当天的营业区间；不营业为空。 */
  open: Span[];
  slotMinutes: number;
  durationMinutes: number;
  turnoverMinutes: number;
  areas: { id: number; name: LocalizedText }[];
  tables: { id: number; code: string; areaId: number; capacityMin: number; capacityMax: number }[];
  /** 现在桌上的客人（和还没清的台），只含落在这个营业日里的。 */
  sessions: TimelineSession[];
};

const MINUTE = 60_000;

/** 画哪些预订：取消和未到店的已经让出桌子，只在列表里看。 */
export const onTimeline = (r: ReservationView) => r.status !== "cancelled" && r.status !== "no_show";

/** 横轴范围：营业时间、预订、在座客人都装得下，对齐到门店本地整点。什么都没有（休息日）返回 null。 */
export function timelineRange(data: Timeline, rows: readonly ReservationView[], timeZone: string): Span | null {
  const spans: Span[] = [...data.open, ...data.sessions, ...rows.filter(onTimeline).map((r) => ({ start: r.startAt, end: r.endAt }))];
  if (spans.length === 0) return null;
  const floorHour = (ms: number) => {
    const past = zonedParts(new Date(ms), timeZone).minutes % 60; // 半小时时区也对得上本地整点
    return Math.floor(ms / MINUTE) * MINUTE - past * MINUTE;
  };
  const start = floorHour(Math.min(...spans.map((s) => s.start)));
  const last = Math.max(...spans.map((s) => s.end));
  const end = floorHour(last) === last ? last : floorHour(last) + 60 * MINUTE;
  return { start, end };
}

/**
 * 每张桌被占着的时段（含清台缓冲）。已入座的预订以在座会话为准（中途换过桌就在新桌上）；
 * 已完成的不算占着：桌子早就让出来了。
 */
export function busySpans(data: Timeline, rows: readonly ReservationView[]): Map<number, Span[]> {
  const buffer = data.turnoverMinutes * MINUTE;
  const out = new Map<number, Span[]>();
  const add = (tableId: number, start: number, end: number) => {
    const list = out.get(tableId);
    if (list) list.push({ start, end: end + buffer });
    else out.set(tableId, [{ start, end: end + buffer }]);
  };
  const live = new Set(data.sessions.map((s) => s.reservationId));
  for (const r of rows) if (r.table && (r.status === "confirmed" || (r.status === "seated" && !live.has(r.id)))) add(r.table.id, r.startAt, r.endAt);
  for (const s of data.sessions) add(s.tableId, s.start, s.end);
  return out;
}

/** 时间格步长（分钟）：订座时段的整数倍，至少 30 分钟（再细手指点不中）。 */
export const gapStep = (slotMinutes: number) => slotMinutes * Math.ceil(30 / slotMinutes);

/** 这张桌可以点出新预订的起点：在时段格上、不早于现在、能在打烊前吃完、和现有占用不重叠。服务端仍会再判一次。 */
export function gapStarts(data: Timeline, busy: readonly Span[], now: number): number[] {
  const step = gapStep(data.slotMinutes) * MINUTE;
  const dining = data.durationMinutes * MINUTE;
  const hold = dining + data.turnoverMinutes * MINUTE;
  const out: number[] = [];
  for (const { start, end } of data.open) {
    for (let t = start; t + dining <= end; t += step) {
      if (t >= now && busy.every((b) => b.end <= t || b.start >= t + hold)) out.push(t);
    }
  }
  return out;
}

/** 「时间」下拉里的选项：当天每个订座时段格里还没过去的。 */
export function slotTimes(data: Timeline, now: number): number[] {
  const out: number[] = [];
  for (const { start, end } of data.open) for (let t = start; t < end; t += data.slotMinutes * MINUTE) if (t >= now) out.push(t);
  return out;
}

/** 新建预订默认几个人：2 位，按这张桌的容量收一收。 */
export const partyFor = (table: { capacityMin: number; capacityMax: number }) => Math.min(table.capacityMax, Math.max(2, table.capacityMin));
