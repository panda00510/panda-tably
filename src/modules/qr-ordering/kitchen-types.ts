// 出单列表（M4.5）的类型和纯函数。客户端和服务端共用，所以不能导入 db。
import type { LocalizedText } from "@/i18n/localized-text";
import type { CancelReason } from "./cancel-types";
import type { OrderedOption } from "./schema";

/** 出单票的年龄档：下单后超过这个分钟数，票的颜色变一档（琥珀 → 红）。厨房看一眼就知道哪张该先出。 */
export const WARN_AFTER_MINUTES = 10;
export const LATE_AFTER_MINUTES = 20;
/** 「最近已出」保留多久：误点了还能撤销。 */
export const RECENT_SERVED_MINUTES = 30;
/** 「最近已出」最多显示多少张。 */
export const RECENT_SERVED_LIMIT = 50;

export type KitchenLine = {
  id: number;
  name: LocalizedText;
  options: OrderedOption[];
  /** 还要做几份（点的减去退的）；0 = 整行退掉了。 */
  quantity: number;
  /** 已退几份（D34）。 */
  cancelled: number;
  /** 厨房还没点「知道了」的退菜：退了几份、最后一次的原因。id 变大 = 又退了，要再响一次。 */
  unseen: { id: number; quantity: number; reason: CancelReason; note: string | null } | null;
  note: string | null;
  /** 这道菜出单的时间（D32），没出为 null。 */
  servedAt: number | null;
};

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

export type KitchenFailReason = "not_found" | "session_closed" | "cancelled" | "invalid";
/** changed：这次调用是否真的改了状态（重复点击、别的平板抢先点了，都是 false）。 */
export type KitchenActionResult = { ok: true; changed: boolean; state: KitchenState } | { ok: false; reason: KitchenFailReason; state: KitchenState };
export type KitchenActions = {
  markServed: (batchId: number) => Promise<KitchenActionResult>;
  undo: (batchId: number) => Promise<KitchenActionResult>;
  serveLine: (lineId: number) => Promise<KitchenActionResult>;
  undoLine: (lineId: number) => Promise<KitchenActionResult>;
  /** 「知道了」：看到了这道菜的退菜。 */
  acknowledge: (lineId: number, upTo: number) => Promise<KitchenActionResult>;
};

/** 出单页上的一下点按（clientX / clientY；键盘触发的 detail 为 0）。 */
export type Tap = { at: number; x: number; y: number; detail: number };
/** 是不是连点：400ms 内、几乎同一个位置的第二下指针点按。点别的地方和键盘操作都不算。 */
export const isRepeatTap = (last: Tap | null, tap: Tap): boolean =>
  last !== null && tap.detail > 0 && tap.at - last.at < 400 && Math.hypot(tap.x - last.x, tap.y - last.y) < 24;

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

/** 新退菜检测（提示音用）：和 takeNewTickets 一样，只挑页面打开之后才出现的。会修改传入的 seen。 */
export function takeNewCancellations(seen: Set<number>, state: KitchenState): boolean {
  const ids = [...state.open, ...state.served].flatMap((t) => t.lines.flatMap((l) => (l.unseen ? [l.unseen.id] : [])));
  const fresh = ids.filter((id) => !seen.has(id));
  for (const id of fresh) seen.add(id);
  return fresh.length > 0;
}

const byAge = (a: KitchenTicket, b: KitchenTicket) => a.createdAt - b.createdAt || a.id - b.id;

/** 这道菜还要厨房做吗。 */
export const toServe = (l: KitchenLine) => l.servedAt === null && l.quantity > 0;

/** 按各行的状态把票放到该在的一边：没有要做的菜、也没有没看的退菜 → 已出（最新的在前），否则 → 待出（按下单先后）。和服务端同一条规则。 */
function place(state: KitchenState, ticket: KitchenTicket, at: number): KitchenState {
  const open = state.open.filter((t) => t.id !== ticket.id);
  const served = state.served.filter((t) => t.id !== ticket.id);
  if (!ticket.lines.some((l) => toServe(l) || l.unseen)) {
    // 整批退光（一道没出过）的票直接拿掉。
    if (ticket.lines.every((l) => l.servedAt === null)) return { ...state, open, served };
    const done = state.served.find((t) => t.id === ticket.id) ?? { ...ticket, servedAt: at };
    return { ...state, open, served: [{ ...done, lines: ticket.lines }, ...served] };
  }
  return { ...state, served, open: [...open, { ...ticket, servedAt: null }].sort(byAge) };
}

/** 乐观更新：整张票出。票不在待出里就原样返回。 */
export function applyServed(state: KitchenState, id: number, at: number): KitchenState {
  const ticket = state.open.find((t) => t.id === id);
  return ticket ? place(state, { ...ticket, lines: ticket.lines.map((l) => (toServe(l) ? { ...l, servedAt: at } : l)) }, at) : state;
}

/** 乐观更新：撤销整张票（只撤回让它出齐的那一次，和服务端一致），票回到待出原位。 */
export function applyUndo(state: KitchenState, id: number): KitchenState {
  const ticket = state.served.find((t) => t.id === id);
  if (!ticket) return state;
  const last = Math.max(...ticket.lines.filter((l) => l.quantity > 0).map((l) => l.servedAt ?? 0));
  return place(state, { ...ticket, lines: ticket.lines.map((l) => (l.quantity > 0 && l.servedAt === last ? { ...l, servedAt: null } : l)) }, 0);
}

/** 乐观更新：出一道 / 撤销一道（D32）。 */
export function applyLine(state: KitchenState, lineId: number, served: boolean, at: number): KitchenState {
  const ticket = [...state.open, ...state.served].find((t) => t.lines.some((l) => l.id === lineId));
  if (!ticket) return state;
  const lines = ticket.lines.map((l) => (l.id === lineId ? { ...l, servedAt: served ? (l.servedAt ?? at) : null } : l));
  return place(state, { ...ticket, lines }, at);
}

/** 乐观更新：「知道了」。 */
export function applyAcknowledge(state: KitchenState, lineId: number, at: number): KitchenState {
  const ticket = [...state.open, ...state.served].find((t) => t.lines.some((l) => l.id === lineId));
  if (!ticket) return state;
  return place(state, { ...ticket, lines: ticket.lines.map((l) => (l.id === lineId ? { ...l, unseen: null } : l)) }, at);
}

/**
 * 操作有了结果之后落到界面上：服务端给了列表就整份收下（连带校时钟、判断提示音）；
 * 失败时只把列表退回操作前的那份——它的 now 是旧的，拿去校时钟会让单子看起来变新、超时的红色变回正常。
 */
export function settleAction(result: KitchenActionResult | null, before: KitchenState, receive: (state: KitchenState) => void, restore: (state: KitchenState) => void) {
  if (result) receive(result.state);
  else restore(before);
}
