// 「哪张桌需要人过去」的规则（M7.3）。纯函数，阈值全部在 ATTENTION 里，改数字只改这一处。
import { overtimeMinutes, type Floor, type FloorTable } from "./board";

export const ATTENTION = {
  /** 过了预计结束时间这么久才提示超时（几分钟的拖延很正常）。 */
  overtimeAfterMin: 10,
  /** 过了预计结束时间这么久，多半是忘了关台。 */
  forgottenAfterEndMin: 180,
  /** 查不到预计结束时间的桌：开台这么久算忘了关台。 */
  forgottenAfterOpenMin: 360,
  /** 关台后这么久还没清台（清台缓冲默认 10 分钟，D1）。 */
  cleaningAfterMin: 10,
  /** 下一个订座还有这么久（或已经过了点），桌上却还有上一拨客人 / 还没清台。 */
  bookingDueWithinMin: 15,
} as const;

/** 客人自己按铃的（D31），永远排在系统推断的前面。 */
export const REQUEST_KINDS = ["help", "bill", "water"] as const;
/** 按紧急程度排：要帮忙 / 买单 > 有客人要来 > 忘关台 > 要水 > 超时 > 清台太久。 */
export const ATTENTION_KINDS = ["help", "bill", "booking", "forgotten", "water", "overtime", "cleaning"] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** 等不得的几样，看板上只有它们用红色；其余（要水、超时、清台太久）用平静一档。 */
const URGENT: readonly AttentionKind[] = ["help", "bill", "booking", "forgotten"];
export const isUrgent = (a: Attention) => URGENT.includes(a.kind);
const rank = (a: Attention) => ATTENTION_KINDS.indexOf(a.kind);

/**
 * minutes：booking = 订座时间过了多少分钟（负数 = 还有多久到）；forgotten = 开台至今；
 * overtime = 超时多少；cleaning = 关台至今；请求 = 发出至今。
 * requestId：只有客人的请求有，点「已处理」用。unserved：只有买单请求有，还没上桌的菜数。
 */
export type Attention = { kind: AttentionKind; minutes: number; requestId?: number; unserved?: number };

const floorMinutes = (ms: number) => Math.floor(ms / 60_000);

/** 这张桌现在需要处理的事，最急的在前；没有返回空。 */
export function tableAttention(t: FloorTable, now: number): Attention[] {
  const out: Attention[] = [];
  if (t.state === "dining") {
    for (const r of t.requests ?? [])
      out.push({ kind: r.kind, minutes: Math.max(0, floorMinutes(now - r.createdAt)), requestId: r.id, unserved: r.unserved });
  }
  const occupied = t.state === "dining" || t.state === "cleaning";
  if (occupied && t.nextReservationAt !== null && t.nextReservationAt - now <= ATTENTION.bookingDueWithinMin * 60_000)
    out.push({ kind: "booking", minutes: floorMinutes(now - t.nextReservationAt) });
  if (t.state === "dining" && t.session) {
    const { openedAt, expectedEndAt } = t.session;
    const open = floorMinutes(now - openedAt);
    const forgotten = expectedEndAt === null ? open >= ATTENTION.forgottenAfterOpenMin : floorMinutes(now - expectedEndAt) >= ATTENTION.forgottenAfterEndMin;
    const over = overtimeMinutes(t, now);
    if (forgotten) out.push({ kind: "forgotten", minutes: open });
    else if (over !== null && over >= ATTENTION.overtimeAfterMin) out.push({ kind: "overtime", minutes: over });
  }
  if (t.state === "cleaning" && t.session?.closedAt != null) {
    const minutes = floorMinutes(now - t.session.closedAt);
    if (minutes >= ATTENTION.cleaningAfterMin) out.push({ kind: "cleaning", minutes });
  }
  return out.sort((a, b) => rank(a) - rank(b));
}

/** 顶部提示条：客人的请求每条一项（各自点掉）；没有请求的桌取它最急的一件，请求都不急时再带上急事。整体按紧急程度、再按拖了多久排。 */
export function floorAttention(floor: Floor): { table: FloorTable; attention: Attention }[] {
  return floor.tables
    .flatMap((table) => {
      const all = tableAttention(table, floor.now);
      const asked = all.filter((a) => a.requestId !== undefined);
      const other = all.find((a) => a.requestId === undefined);
      const items = asked.length === 0 ? all.slice(0, 1) : other && isUrgent(other) && !asked.some(isUrgent) ? [...asked, other] : asked;
      return items.map((attention) => ({ table, attention }));
    })
    .sort((a, b) => rank(a.attention) - rank(b.attention) || b.attention.minutes - a.attention.minutes);
}
