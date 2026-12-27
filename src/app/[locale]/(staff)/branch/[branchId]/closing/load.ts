import { notFound } from "next/navigation";
import type { LocalizedText } from "@/i18n/localized-text";
import { db } from "@/lib/db";
import { dateInput } from "@/lib/input";
import { getStaffNames, requireBranchAccess, requireRole } from "@/modules/auth";
import {
  listMethodChanges,
  listOpenTabs,
  listPaidBills,
  listUnpaidClosures,
  settledSessionIds,
  summarizeBills,
  type BillCharge,
  type OpenTab,
  type PaymentMethod,
  type TakingsSummary,
} from "@/modules/billing";
import { listTables } from "@/modules/branch-tables";
import { currentBusinessDate, getBranch, getBusinessDays } from "@/modules/branches";
import { CANCEL_REASONS, listCancellations, listClosedSessionIds, type CancelReason } from "@/modules/qr-ordering";

/*
 * 日结的数据（M8.3）：app 层把各模块拼起来，不跨模块读表。经理及以上（这里再查一次权限）。
 * 一天 = 门店的一个营业日，和总部看板同一个口径，所以两边数字对得上。时间都是毫秒时间戳，界面按门店时区显示。
 */
export type ClosingData = {
  branch: { id: number; name: LocalizedText; timeZone: string };
  date: string;
  /** 门店当前营业日。 */
  today: string;
  takings: TakingsSummary;
  bills: {
    id: number;
    tableCode: string;
    paidAt: number;
    method: PaymentMethod;
    subtotalCents: number;
    charges: BillCharge[];
    totalCents: number;
    /** 付款方式更正的每一步，先后顺序；第一步的 from 是收款时选的。 */
    changes: { id: number; from: PaymentMethod; to: PaymentMethod; at: number; by: string | null }[];
  }[];
  cancellations: {
    id: number;
    at: number;
    tableCode: string;
    name: LocalizedText;
    quantity: number;
    valueCents: number;
    reason: CancelReason;
    note: string | null;
    served: boolean;
    by: string | null;
  }[];
  cancelled: { quantity: number; valueCents: number; byReason: { reason: CancelReason; quantity: number; valueCents: number }[] };
  /** 欠着钱关掉的桌。totalCents 为空 = 当时没记含费用的合计。 */
  writeOffs: { id: number; tableCode: string; at: number; by: string | null; subtotalCents: number; totalCents: number | null; backfilled: boolean }[];
  /** 应收 $0 就关掉的桌数（没点菜，或全退了）。 */
  freeCloses: number;
  /** 还没结账的桌；只有看当前营业日时才有。 */
  open: (Omit<OpenTab, "tableId"> & { tableCode: string })[];
};

export async function loadClosing(branchId: number, requested: unknown, now = new Date()): Promise<ClosingData> {
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  const branch = await getBranch(branchId);
  if (!branch) notFound();

  const today = await currentBusinessDate(branch, now);
  // 乱写的、将来的日期看今天。
  const parsed = dateInput.safeParse(requested);
  const date = parsed.success && parsed.data <= today ? parsed.data : today;
  const { from, to } = (await getBusinessDays(branch, date, date))[0]!;

  // 钱相关的几项在同一个只读快照里读：读到一半有人收款、退菜、改付款方式时，不会已收和未结两边都没有、或两边都算。
  const { paid, writeOffs, cancellations, closedIds, open, changes, settled } = await db.transaction(
    async (tx) => {
      // 事务只有一个连接：一条一条查。
      const paid = await listPaidBills(branchId, from, to, tx);
      const writeOffs = await listUnpaidClosures(branchId, from, to, tx);
      const cancellations = await listCancellations(branchId, from, to, tx);
      const closedIds = await listClosedSessionIds(branchId, from, to, tx);
      const open = date === today ? await listOpenTabs(branchId, tx) : [];
      const changes = await listMethodChanges(paid.map((b) => b.id), tx);
      const settled = await settledSessionIds(closedIds, tx);
      return { paid, writeOffs, cancellations, closedIds, open, changes, settled };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const tables = await listTables(branchId, { includeArchived: true });
  const names = await getStaffNames(
    [...new Set([...changes.map((c) => c.changedBy), ...cancellations.map((c) => c.cancelledBy), ...writeOffs.map((w) => w.closedBy)])].filter((id) => id !== null),
  );
  const nameOf = (id: number | null) => (id === null ? null : (names.get(id) ?? null));
  const codes = new Map(tables.map((t) => [t.id, t.code]));
  const codeOf = (tableId: number) => codes.get(tableId) ?? String(tableId);
  const sum = (rows: { quantity: number; valueCents: number }[]) => ({
    quantity: rows.reduce((n, r) => n + r.quantity, 0),
    valueCents: rows.reduce((n, r) => n + r.valueCents, 0),
  });

  return {
    branch: { id: branch.id, name: branch.name, timeZone: branch.timezone },
    date,
    today,
    takings: summarizeBills(paid),
    bills: paid.map((b) => ({
      id: b.id,
      tableCode: b.tableCode,
      paidAt: b.paidAt!.getTime(),
      method: b.paymentMethod!,
      subtotalCents: b.subtotalCents,
      charges: b.charges,
      totalCents: b.totalCents,
      changes: changes
        .filter((c) => c.billId === b.id)
        .map((c) => ({ id: c.id, from: c.fromMethod, to: c.toMethod, at: c.changedAt.getTime(), by: nameOf(c.changedBy) })),
    })),
    cancellations: cancellations.map((c) => ({
      id: c.id,
      at: c.cancelledAt.getTime(),
      tableCode: codeOf(c.tableId),
      name: c.name,
      quantity: c.quantity,
      valueCents: c.valueCents,
      reason: c.reason,
      note: c.note,
      served: c.served,
      by: nameOf(c.cancelledBy),
    })),
    cancelled: {
      ...sum(cancellations),
      byReason: CANCEL_REASONS.map((reason) => ({ reason, ...sum(cancellations.filter((c) => c.reason === reason)) })).filter((r) => r.quantity > 0),
    },
    writeOffs: writeOffs.map((w) => ({
      id: w.id,
      tableCode: w.tableCode,
      at: w.closedAt.getTime(),
      by: nameOf(w.closedBy),
      subtotalCents: w.subtotalCents,
      totalCents: w.totalCents,
      backfilled: w.backfilled,
    })),
    freeCloses: closedIds.filter((id) => !settled.has(id)).length,
    // 按桌号的自然顺序：A2 排在 A10 前面
    open: open.map(({ tableId, ...rest }) => ({ tableCode: codeOf(tableId), ...rest })).sort((a, b) => a.tableCode.localeCompare(b.tableCode, "en", { numeric: true })),
  };
}
