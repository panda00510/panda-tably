import { z } from "zod";
import { SessionNotFoundError, SessionStateError } from "@/modules/qr-ordering";
import type { BillError, BillView } from "./bill-types";
import type { Bill } from "./service";
import { BillTooLargeError } from "./tax";
import { MissingTaxRulesError } from "./tax-rules";

/** 数据库行 → 可序列化的界面数据。 */
export const toBillView = (b: Bill): BillView => ({
  id: b.id,
  status: b.status,
  orderType: b.orderType,
  tableCode: b.tableCode,
  lines: b.lines,
  subtotalCents: b.subtotalCents,
  charges: b.charges,
  totalCents: b.totalCents,
  paymentMethod: b.paymentMethod,
  paidAt: b.paidAt?.getTime() ?? null,
});

/** 已知的业务错误 → 界面能显示的错误码；其他错误原样抛出（交给出错页和日志）。 */
export function billError(e: unknown): BillError {
  if (e instanceof MissingTaxRulesError) return "missingRules";
  if (e instanceof BillTooLargeError) return "tooLarge";
  if (e instanceof SessionNotFoundError) return "notFound";
  if (e instanceof SessionStateError) return "badState";
  if (e instanceof z.ZodError) return "invalid";
  throw e;
}
