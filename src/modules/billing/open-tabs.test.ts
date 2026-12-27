import { expect, test, vi } from "vitest";
import { listOpenTabs } from "./closing";
import { MAX_SUBTOTAL_CENTS } from "./tax";

// 一桌欠款超过账单金额上限（标价多打了几个 0 时做得到）：日结页不能整页打不开。
vi.mock("@/modules/qr-ordering", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/qr-ordering")>()),
  listLiveSessions: vi.fn(async () => [{ id: 1, tableId: 1, status: "open" }]),
  listOrders: vi.fn(async () => [{ remainingSubtotalCents: MAX_SUBTOTAL_CENTS + 1 }]),
}));
vi.mock("./tax-rules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tax-rules")>()),
  getTaxRules: vi.fn(async () => []),
}));

test("超过上限的欠款桌只给菜品小计，含费用合计留空", async () => {
  expect(await listOpenTabs(1)).toEqual([{ tableId: 1, subtotalCents: MAX_SUBTOTAL_CENTS + 1, totalCents: null }]);
});
