// 账单的界面 / server action 之间传递的数据（可序列化，不含数据库依赖，客户端组件可以直接导入）。
import type { Floor, FloorActions, UnservedBatch } from "@/modules/branch-tables";
import type { BillLine, BillStatus } from "./schema";
import type { BillCharge, OrderType } from "./tax";

// 放在这里而不是 schema.ts：客户端组件要用这个列表，从 schema 导入会把整个 drizzle 打进浏览器包。
export const PAYMENT_METHODS = ["cash", "card", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type BillView = {
  id: number;
  status: BillStatus;
  orderType: OrderType;
  tableCode: string;
  lines: BillLine[];
  subtotalCents: number;
  charges: BillCharge[];
  totalCents: number;
  paymentMethod: PaymentMethod | null;
  /** 付款时间（毫秒时间戳），未付为 null。 */
  paidAt: number | null;
};

export type BillError = "missingRules" | "notFound" | "badState" | "invalid" | "nothingDue" | "tooLarge";

export type BillLoadResult = { ok: true; bill: BillView } | { ok: false; error: BillError };
/**
 * 付款结果。成功和 stale 都带回最新桌态，界面直接覆盖看板；
 * stale = 看账单期间账单变了（加单、退菜、改税费），合计对不上：账单已刷新、没付款，让员工看过新合计再确认。
 */
export type BillPayResult =
  /** alreadyPaid：这单早就付过了（同事先收的，或断网后重试），这次什么也没记；实际的付款方式在 bill.paymentMethod。 */
  | { ok: true; bill: BillView; floor: Floor; alreadyPaid: boolean }
  | { ok: false; error: "stale"; bill: BillView; floor: Floor }
  /** 厨房还有没出的单（D16）：没付款，界面列出它们，员工确认后带 confirmUnserved 再付一次。 */
  | { ok: false; error: "unserved"; unserved: UnservedBatch[]; floor: Floor }
  | { ok: false; error: BillError; floor: Floor };

export type BillActions = {
  load: (sessionId: number) => Promise<BillLoadResult>;
  pay: (sessionId: number, method: PaymentMethod, expectedTotalCents: number, confirmUnserved?: boolean) => Promise<BillPayResult>;
  /** 应收 $0 时不收款关台（D36）：和桌态看板的关台是同一个操作。 */
  close: FloorActions["close"];
};

export type TaxRuleDraft = { name: string; rateBp: number; cascading: boolean };
export type SaveTaxRulesResult = { ok: true } | { ok: false; error: "invalid" };
