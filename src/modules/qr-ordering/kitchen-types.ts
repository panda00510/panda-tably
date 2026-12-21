// 出单列表（M4.5）的类型和纯函数。客户端和服务端共用，所以不能导入 db。
import type { LocalizedText } from "@/i18n/localized-text";
import type { OrderedOption } from "./schema";

/** 出单票的年龄档：下单后超过这个分钟数，票的颜色变一档（琥珀 → 红）。厨房看一眼就知道哪张该先出。 */
export const WARN_AFTER_MINUTES = 10;
export const LATE_AFTER_MINUTES = 20;
/** 「最近已出」保留多久：误点了还能撤销。 */
export const RECENT_SERVED_MINUTES = 30;
/** 「最近已出」最多显示多少张。 */
export const RECENT_SERVED_LIMIT = 50;

export type KitchenLine = { id: number; name: LocalizedText; options: OrderedOption[]; quantity: number; note: string | null };

/** 一张出单票 = 一个下单批次。时间都是毫秒时间戳。 */
export type KitchenTicket = {
  id: number;
  seq: number;
  tableId: number;
  tableCode: string;
  createdAt: number;
  servedAt: number | null;
  lines: KitchenLine[];
};

/** now：服务器时钟，客户端用它校准「已下单多久」，不依赖平板自己的时间。 */
export type KitchenState = { now: number; open: KitchenTicket[]; served: KitchenTicket[] };

export type KitchenFailReason = "not_found" | "session_closed" | "invalid";
/** changed：这次调用是否真的改了状态（重复点击、别的平板抢先点了，都是 false）。 */
export type KitchenActionResult = { ok: true; changed: boolean; state: KitchenState } | { ok: false; reason: KitchenFailReason; state: KitchenState };
export type KitchenActions = {
  markServed: (batchId: number) => Promise<KitchenActionResult>;
  undo: (batchId: number) => Promise<KitchenActionResult>;
};

export type AgeLevel = "fresh" | "warn" | "late";
export function ageLevel(ageMs: number): AgeLevel {
  const minutes = ageMs / 60_000;
  return minutes >= LATE_AFTER_MINUTES ? "late" : minutes >= WARN_AFTER_MINUTES ? "warn" : "fresh";
}

/**
 * 新单检测（提示音用，D17）：把 state 里 seen 里没有的待出票挑出来，并把 state 里所有票（待出 + 最近已出）都记进 seen。
 * 所以只有「页面加载之后才出现」的票会触发提示音；撤销已出让旧票回到待出、轮询重复返回同一张票，都不算新单。
 * 会修改传入的 seen。
 */
export function takeNewTickets(seen: Set<number>, state: KitchenState): KitchenTicket[] {
  const fresh = state.open.filter((t) => !seen.has(t.id));
  for (const t of [...state.open, ...state.served]) seen.add(t.id);
  return fresh;
}

const byAge = (a: KitchenTicket, b: KitchenTicket) => a.createdAt - b.createdAt || a.id - b.id;

/** 乐观更新：把票从待出移到已出（最新的在前）。票不在待出里就原样返回。 */
export function applyServed(state: KitchenState, id: number, at: number): KitchenState {
  const ticket = state.open.find((t) => t.id === id);
  if (!ticket) return state;
  return { ...state, open: state.open.filter((t) => t.id !== id), served: [{ ...ticket, servedAt: at }, ...state.served] };
}

/** 乐观更新：撤销，票回到待出，按下单先后插回原位。 */
export function applyUndo(state: KitchenState, id: number): KitchenState {
  const ticket = state.served.find((t) => t.id === id);
  if (!ticket) return state;
  return { ...state, served: state.served.filter((t) => t.id !== id), open: [...state.open, { ...ticket, servedAt: null }].sort(byAge) };
}
