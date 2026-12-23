import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { LocalizedText } from "@/i18n/localized-text";
import { brandScope, timestamps } from "@/lib/db/columns";
import { staffUsers } from "@/modules/auth/schema";
import { branches } from "@/modules/branches/schema";
import { tableSessions, type OrderedOption } from "@/modules/qr-ordering/schema";
import type { BillCharge } from "./tax";

/**
 * 税费规则：每家门店 × 订单类型一组有序规则，seq 就是计算顺序（calculateBill 按数组顺序算）。
 * (branch, order_type, seq) 唯一；费率用基点，check 与 taxRuleInput 的 0–10000 一致。
 * 读不到某个 (门店, 订单类型) 的规则行 = 配置缺失，账单直接报错而不是悄悄不收税（ARCHITECTURE 第 17 节）。
 */
export const taxRules = pgTable(
  "tax_rules",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    orderType: text("order_type").$type<"dine_in" | "takeaway">().notNull(),
    seq: integer("seq").notNull(),
    name: text("name").notNull(),
    rateBp: integer("rate_bp").notNull(),
    cascading: boolean("cascading").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("tax_rules_branch_type_seq_uq").on(t.branchId, t.orderType, t.seq),
    check("tax_rules_order_type_valid", sql`${t.orderType} IN ('dine_in', 'takeaway')`),
    check("tax_rules_rate_bp_valid", sql`${t.rateBp} BETWEEN 0 AND 10000`),
    check("tax_rules_seq_valid", sql`${t.seq} >= 1`),
    check("tax_rules_name_valid", sql`length(btrim(${t.name})) BETWEEN 1 AND 60`),
  ],
);

export const BILL_STATUSES = ["open", "paid"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];
export const PAYMENT_METHODS = ["cash", "card", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** 账单上的一行：下单时的快照（菜名多语言、选项、单价），批次序号只用来分组展示。 */
export type BillLine = {
  batchSeq: number;
  name: LocalizedText;
  options: OrderedOption[];
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  note: string | null;
};

/**
 * 账单：一个会话最多一张（session_id 唯一，是「生成账单」并发的仲裁者）。
 * 明细、各项税费、合计都是快照（jsonb）：付款前每次重新生成会整体覆盖；付款后冻结，之后改菜单、改税率都不影响。
 * 没有真实支付：只记付款方式的标签（现金 / 刷卡 / 其他）。
 */
export const bills = pgTable(
  "bills",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "restrict" }),
    orderType: text("order_type").$type<"dine_in" | "takeaway">().notNull(),
    // 桌号快照（换桌 / 改桌号不影响已出的账单）。
    tableCode: text("table_code").notNull(),
    status: text("status").$type<BillStatus>().notNull().default("open"),
    lines: jsonb("lines").$type<BillLine[]>().notNull(),
    subtotalCents: integer("subtotal_cents").notNull(),
    charges: jsonb("charges").$type<BillCharge[]>().notNull(),
    totalCents: integer("total_cents").notNull(),
    paymentMethod: text("payment_method").$type<PaymentMethod>(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    paidBy: integer("paid_by").references(() => staffUsers.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("bills_session_uq").on(t.sessionId),
    index("bills_branch_status_idx").on(t.branchId, t.status),
    // 经营看板按「门店 + 付款时间」汇总营业额（M5.2）；只索引已付账单。
    index("bills_branch_paid_idx").on(t.branchId, t.paidAt).where(sql`${t.status} = 'paid'`),
    check("bills_status_valid", sql`${t.status} IN ('open', 'paid')`),
    check("bills_order_type_valid", sql`${t.orderType} IN ('dine_in', 'takeaway')`),
    check("bills_method_valid", sql`${t.paymentMethod} IS NULL OR ${t.paymentMethod} IN ('cash', 'card', 'other')`),
    // 状态与付款信息一一对应：paid 必须有付款时间和方式，open 必须都没有。
    check(
      "bills_paid_match",
      sql`(${t.status} = 'paid' AND ${t.paidAt} IS NOT NULL AND ${t.paymentMethod} IS NOT NULL) OR (${t.status} = 'open' AND ${t.paidAt} IS NULL AND ${t.paymentMethod} IS NULL)`,
    ),
    check("bills_money_valid", sql`${t.subtotalCents} >= 0 AND ${t.totalCents} >= ${t.subtotalCents}`),
  ],
);

/**
 * 付款方式更正（D37）。只追加：bills.payment_method 永远是当前方式（日结按它算），改过几次这里就有几行，
 * 第一行的 from_method 是最初收款时选的方式。金额从不改。
 */
export const billMethodChanges = pgTable(
  "bill_method_changes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    billId: integer("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "cascade" }),
    fromMethod: text("from_method").$type<PaymentMethod>().notNull(),
    toMethod: text("to_method").$type<PaymentMethod>().notNull(),
    changedBy: integer("changed_by").references(() => staffUsers.id, { onDelete: "set null" }),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    // 同一次点按重试只记一步。
    requestKey: text("request_key").notNull(),
  },
  (t) => [
    uniqueIndex("bill_method_changes_bill_key_uq").on(t.billId, t.requestKey),
    check(
      "bill_method_changes_methods_valid",
      sql`${t.fromMethod} IN ('cash', 'card', 'other') AND ${t.toMethod} IN ('cash', 'card', 'other') AND ${t.fromMethod} <> ${t.toMethod}`,
    ),
  ],
);

/**
 * 欠着钱却不收款关台（经理强制关台）。只追加，关台的同一个事务里写；应收 $0 和没点菜的桌不进这张表。
 * backfilled = 这张表上线之前关的台（迁移补的行）：当时没记是谁、没记含费用的合计，只有菜品金额能从订单算出来。
 */
export const unpaidClosures = pgTable(
  "unpaid_closures",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    tableCode: text("table_code").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    closedBy: integer("closed_by").references(() => staffUsers.id, { onDelete: "set null" }),
    /** 菜品金额（不含费用，退掉的份数不算）。 */
    subtotalCents: integer("subtotal_cents").notNull(),
    /** 含服务费和税的应收；关台时税费规则缺失、或补录的老数据为空。 */
    totalCents: integer("total_cents"),
    backfilled: boolean("backfilled").notNull().default(false),
  },
  (t) => [
    uniqueIndex("unpaid_closures_session_uq").on(t.sessionId),
    index("unpaid_closures_branch_idx").on(t.branchId, t.closedAt),
    check("unpaid_closures_money_valid", sql`${t.subtotalCents} > 0 AND (${t.totalCents} IS NULL OR ${t.totalCents} >= ${t.subtotalCents})`),
  ],
);
