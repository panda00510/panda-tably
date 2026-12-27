import { z } from "zod";
import { textInput } from "@/lib/input";

/** 订单类型：堂食 / 外带，各自一套有序税费规则。 */
export const ORDER_TYPES = ["dine_in", "takeaway"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/**
 * 一条税费规则。费率用基点（bp）存：1% = 100bp，9% = 900bp，避免浮点。
 * cascading=true：基数 = 小计 + 此前所有已算出的费用（堂食的 GST 叠在 Service Charge 之上）；
 * cascading=false：基数 = 小计。
 */
export type TaxRule = { name: string; rateBp: number; cascading: boolean };

/** 后台保存规则时的校验；规则数组的顺序就是计算顺序。 */
export const MAX_RULES = 10;
export const MAX_RATE_BP = 10_000;
export const taxRuleInput = z.object({
  name: textInput().trim().min(1).max(60),
  rateBp: z.int().min(0).max(MAX_RATE_BP),
  cascading: z.boolean(),
});
export const taxRulesInput = z.array(taxRuleInput).max(MAX_RULES);

/**
 * 小计上限 1 亿分（100 万新币）。最坏情况：10 条 100% 级联，基数翻 2^10 倍，
 * 基数 × 10_000bp ≈ 1e8 × 1024 × 1e4 ≈ 1e15，仍低于 Number.MAX_SAFE_INTEGER（≈9e15），整数乘法不丢精度。
 */
export const MAX_SUBTOTAL_CENTS = 100_000_000;
/** 一桌的菜品金额超过了上面的上限（标价多打几个 0 时做得到），出不了账单：业务错误，不是调用方的 bug。 */
export class BillTooLargeError extends Error {}

export type BillCharge = { name: string; rateBp: number; baseCents: number; amountCents: number };
export type BillTotals = { subtotalCents: number; charges: BillCharge[]; totalCents: number };

/** cents × bp / 10000，half-up 取整到分（输入均为非负整数，所以 floor(x + 0.5) 即四舍五入）。 */
function percentOf(cents: number, rateBp: number): number {
  return Math.floor((cents * rateBp + 5000) / 10_000);
}

/**
 * 结账计算：按规则顺序逐条算费用，每条 half-up 取整到分后再进入下一条。
 * 对整张账单的小计算，不逐行算（逐行取整会让「行合计 ≠ 账单合计」）。
 * 非法输入（负数、小数、超上限、规则过多或费率越界）抛 RangeError——这是调用方的 bug，不是用户输入。
 * 空账单（小计 0）合法：每条费用 0，保留在 charges 里供界面照常展示。
 */
export function calculateBill(subtotalCents: number, rules: readonly TaxRule[]): BillTotals {
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0 || subtotalCents > MAX_SUBTOTAL_CENTS) {
    throw new RangeError(`subtotalCents must be an integer in [0, ${MAX_SUBTOTAL_CENTS}]`);
  }
  if (rules.length > MAX_RULES) throw new RangeError(`at most ${MAX_RULES} tax rules`);

  const charges: BillCharge[] = [];
  let accrued = 0;
  for (const r of rules) {
    if (!Number.isInteger(r.rateBp) || r.rateBp < 0 || r.rateBp > MAX_RATE_BP) {
      throw new RangeError(`rateBp must be an integer in [0, ${MAX_RATE_BP}]: ${r.name}`);
    }
    const baseCents = r.cascading ? subtotalCents + accrued : subtotalCents;
    const amountCents = percentOf(baseCents, r.rateBp);
    charges.push({ name: r.name, rateBp: r.rateBp, baseCents, amountCents });
    accrued += amountCents;
  }
  return { subtotalCents, charges, totalCents: subtotalCents + accrued };
}
