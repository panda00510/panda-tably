// billing 模块的唯一对外出口。其他模块只能从 "@/modules/billing" 导入这里列出的东西。
// 依赖方向：billing → qr-ordering（读订单批次、关台）→ branch-tables；qr-ordering 不认识 billing，所以不成环。
export {
  calculateBill,
  MAX_RATE_BP,
  MAX_RULES,
  MAX_SUBTOTAL_CENTS,
  ORDER_TYPES,
  taxRuleInput,
  taxRulesInput,
  type BillCharge,
  type BillTotals,
  type OrderType,
  type TaxRule,
} from "./tax";
export { BILL_STATUSES, PAYMENT_METHODS, type BillLine, type BillStatus, type PaymentMethod } from "./schema";
export { DEFAULT_TAX_RULES, getTaxRules, listTaxRules, MissingTaxRulesError, replaceTaxRules, seedDefaultTaxRules } from "./tax-rules";
export { cancelDish, closeWithoutPayment, correctionInput, correctPaymentMethod, generateBill, getBill, hasUnpaidOrders, markBillPaid, payInput, type Bill, type CorrectionResult, type PayResult } from "./service";
// 日结（M8.3）。
export { listMethodChanges, listOpenTabs, listPaidBills, listUnpaidClosures, settledSessionIds, summarizeBills, type OpenTab, type PaidBill, type TakingsSummary } from "./closing";
export type { PaymentProvider } from "./payment";
export { seedTaxRules } from "./seed";
export { billError, toBillView } from "./api";
export type { BillActions, BillError, BillLoadResult, BillPayResult, BillView, SaveTaxRulesResult, TaxRuleDraft } from "./bill-types";
// 经营统计（M5.2）：营业额按门店 / 日、各项费用合计、一批会话的实收。
export { getChargeTotalsByBranch, getPaidSessionIds, getPaidTotalsBySessions, getRevenueByBranchDay, type ChargeTotal, type DailyRevenue } from "./stats";
