import type { PaymentMethod } from "./schema";

/**
 * 支付通道占位（本期没有真实支付）：markBillPaid 只记录店员选的付款方式标签。
 * 接 Stripe / PayNow 等通道时实现这个接口，在 markBillPaid 事务提交之前调用 charge，成功才落库；
 * 现在没有实现，也没有调用方——别在这里再加东西，等真有通道再按它的回调模型设计（异步确认很可能要多一个 pending 状态）。
 */
export interface PaymentProvider {
  readonly name: string;
  charge(input: { billId: number; amountCents: number; method: PaymentMethod }): Promise<{ ok: true; reference: string } | { ok: false; reason: string }>;
}
