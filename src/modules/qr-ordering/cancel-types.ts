// 退菜（D34）的常量和界面数据形状。客户端组件可以直接导入（不依赖数据库）。
import type { LocalizedText } from "@/i18n/localized-text";
import type { OrderedOption } from "./schema";

export const CANCEL_REASONS = ["changed_mind", "wrong_order", "sold_out", "dish_problem", "other"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
/** 退菜备注最多几个字；原因选「其他」时必填。 */
export const CANCEL_NOTE_MAX = 100;

export type CancelInput = {
  lineId: number;
  quantity: number;
  /** 员工在画面上看到的剩余份数：对不上说明刚被别人改过，不照旧画面退。 */
  expectedRemaining: number;
  reason: CancelReason;
  note?: string;
  requestKey: string;
};

/**
 * closed：这桌已结账或关台；changed：份数刚被别人改过；needs_manager：这道菜已经出了，要经理退；
 * not_found：不是本店这一桌的菜。
 */
export type CancelFailReason = "not_found" | "closed" | "changed" | "needs_manager" | "invalid";

export type StaffOrderLine = {
  id: number;
  name: LocalizedText;
  options: OrderedOption[];
  note: string | null;
  /** 下单时点了几份。 */
  ordered: number;
  /** 退完还剩几份。 */
  remaining: number;
  served: boolean;
  cancellations: { id: number; quantity: number; reason: CancelReason; note: string | null; at: number }[];
};
/** 员工桌台面板里看到的一次下单。 */
export type StaffOrder = { seq: number; createdAt: number; byStaff: boolean; lines: StaffOrderLine[] };

export type StaffOrdersView = { orders: StaffOrder[]; canCancelServed: boolean };
export type CancelDishResult = ({ ok: true } | { ok: false; error: CancelFailReason }) & { view: StaffOrdersView };
