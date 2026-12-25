import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { LocalizedText } from "@/i18n/localized-text";
import { brandScope, localizedText } from "@/lib/db/columns";
import { staffUsers } from "@/modules/auth/schema";
import { branches } from "@/modules/branches/schema";
import { menuItems } from "@/modules/hq-menu/schema";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema";
import { CANCEL_REASONS, CANCEL_NOTE_MAX, type CancelReason } from "./cancel-types";
import type { ServiceKind } from "./guest-types";

export const SESSION_STATUSES = ["open", "closed", "cleared"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * 桌台会话：一桌客人从开台到清台的完整过程（扫码点单、账单都挂在它下面）。
 * open = 用餐中 → closed = 已关台、等清台 → cleared = 已清台（历史）。
 *
 * 防并发开台靠部分唯一索引：一张桌同时最多一个「活着的」会话（open 或 closed）。
 * 两个服务员同时开同一张桌，后到的插入会撞唯一索引；桌还没清台（closed）也不能再开。
 * 桌态不存：由会话和 table_blocks 推导（branch-tables 的 deriveFloor）。
 */
export const tableSessions = pgTable(
  "table_sessions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    // 冗余的门店 id（桌台本来就属于某店）：会话查询、权限范围直接按它限定，不用越过模块边界去 join 桌台表。
    // 换桌只能换到同一家门店的桌，所以它不会变。
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    tableId: integer("table_id")
      .notNull()
      .references(() => diningTables.id, { onDelete: "restrict" }),
    status: text("status").$type<SessionStatus>().notNull().default("open"),
    partySize: integer("party_size"),
    // 开台时占桌的 table_blocks（walk-in）；关台时释放，换桌时跟着换。别的模块的表，只存 id。
    blockId: integer("block_id").references(() => tableBlocks.id, { onDelete: "restrict" }),
    openedBy: integer("opened_by").references(() => staffUsers.id, { onDelete: "set null" }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    // 共享购物车的版本号：每次改购物车 +1。食客提交时带上自己看到的版本，对不上就拿最新的购物车重新确认（防覆盖、防重复下单）。
    cartVersion: integer("cart_version").notNull().default(0),
    // 这一拨客人的点单页凭它认自己的会话（M7.4）：换了一拨客人后旧手机不能再动新购物车；关台后凭它看实收。不可猜。
    guestKey: uuid("guest_key").notNull().defaultRandom(),
    // 员工开台请求的编号（M13）：回应丢了再发一次，认得出是同一次开台，不报「这桌已在用餐」。预订入座和历史数据为空。
    requestKey: text("request_key"),
  },
  (t) => [
    uniqueIndex("table_sessions_branch_request_key_uq").on(t.brandId, t.branchId, t.requestKey),
    uniqueIndex("table_sessions_one_live_per_table_uq").on(t.tableId).where(sql`${t.status} IN ('open', 'closed')`),
    index("table_sessions_table_idx").on(t.tableId, t.openedAt),
    // 经营看板按「门店 + 开台时间」数开台（M5.2）。
    index("table_sessions_branch_opened_idx").on(t.branchId, t.openedAt),
    // 日结要找这个营业日里关掉的桌。
    index("table_sessions_branch_closed_idx").on(t.branchId, t.closedAt),
    index("table_sessions_branch_live_idx").on(t.branchId).where(sql`${t.status} IN ('open', 'closed')`),
    check("table_sessions_status_valid", sql`${t.status} IN ('open', 'closed', 'cleared')`),
    // 时间戳和状态一一对应，绕过 service 也写不出「已清台却没有关台时间」这类数据。
    check(
      "table_sessions_times_match_status",
      sql`(${t.status} = 'open' AND ${t.closedAt} IS NULL AND ${t.clearedAt} IS NULL)
        OR (${t.status} = 'closed' AND ${t.closedAt} IS NOT NULL AND ${t.clearedAt} IS NULL)
        OR (${t.status} = 'cleared' AND ${t.closedAt} IS NOT NULL AND ${t.clearedAt} IS NOT NULL)`,
    ),
    check("table_sessions_party_size_valid", sql`${t.partySize} IS NULL OR ${t.partySize} BETWEEN 1 AND 100`),
  ],
);

/** 已选的选项：选项组 id → 选项 id 列表（和 hq-menu 的 priceSelection 入参一致）。 */
export type OptionSelection = Record<string, string[]>;

/**
 * 共享购物车的一行。同桌所有人共用一个购物车（挂在会话下），按行增减，不整车覆盖，所以多部手机同时加菜互不覆盖。
 * 价格不存：展示和提交时按当时的菜单现算。client_key 让「加一行」幂等（网络重试不会加出两行）。
 */
export const cartLines = pgTable(
  "cart_lines",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    options: jsonb("options").$type<OptionSelection>().notNull().default({}),
    quantity: integer("quantity").notNull(),
    note: text("note"),
    clientKey: text("client_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cart_lines_session_key_uq").on(t.sessionId, t.clientKey),
    check("cart_lines_quantity_valid", sql`${t.quantity} BETWEEN 1 AND 20`),
  ],
);

/**
 * 已执行过的购物车改动（加行的 clientKey、数量增减的 changeKey）：(session_id, change_key) 唯一，网络重试同一个 key 时只算一次。
 * 随会话级联删除；只存 key，量很小。
 */
export const cartChanges = pgTable(
  "cart_changes",
  {
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    changeKey: text("change_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.changeKey] })],
);

/**
 * 下单批次：一次「提交」生成一批，送厨房。同一会话内 seq 从 1 递增。
 * (session_id, idempotency_key) 唯一：同一次提交重试只产生一批。
 */
export const orderBatches = pgTable(
  "order_batches",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "restrict" }),
    seq: integer("seq").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    subtotalCents: integer("subtotal_cents").notNull(),
    // M4.5 出单：submitted → served（可撤销回 submitted）。served_at 是标记已出的时刻，「最近已出」按它排。
    status: text("status").$type<"submitted" | "served">().notNull().default("submitted"),
    servedAt: timestamp("served_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // 员工代点（D35）的那位员工；客人扫码下的单为空。
    placedBy: integer("placed_by").references(() => staffUsers.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("order_batches_session_seq_uq").on(t.sessionId, t.seq),
    uniqueIndex("order_batches_session_key_uq").on(t.sessionId, t.idempotencyKey),
    index("order_batches_branch_idx").on(t.branchId, t.createdAt),
    // 出单列表：只扫本店还没出的批次（已出的批次占绝大多数）。
    index("order_batches_open_idx").on(t.branchId, t.createdAt).where(sql`${t.status} = 'submitted'`),
    check("order_batches_status_valid", sql`${t.status} IN ('submitted', 'served')`),
    check("order_batches_served_at_match", sql`(${t.status} = 'served') = (${t.servedAt} IS NOT NULL)`),
    check("order_batches_subtotal_valid", sql`${t.subtotalCents} >= 0`),
  ],
);

export type OrderedOption = { group: LocalizedText; option: LocalizedText; priceDeltaCents: number };

/**
 * 订单行快照：下单那一刻的多语言菜名、选项名和单价。之后总部改名改价、菜品归档都不影响已下的单和账单。
 * item_id 只做统计用，不加外键（快照不该被菜单的删除牵连）。
 */
export const orderLines = pgTable(
  "order_lines",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    batchId: integer("batch_id")
      .notNull()
      .references(() => orderBatches.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    name: localizedText("name").notNull(),
    options: jsonb("options").$type<OrderedOption[]>().notNull().default([]),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
    note: text("note"),
    // 按菜出单（D32）：这道菜出了没有、几点出的。票的状态（order_batches.status）由各行推导，见 kitchen.ts。
    servedAt: timestamp("served_at", { withTimezone: true }),
  },
  (t) => [
    index("order_lines_batch_idx").on(t.batchId),
    check("order_lines_quantity_valid", sql`${t.quantity} BETWEEN 1 AND 20`),
    check("order_lines_money_valid", sql`${t.unitPriceCents} >= 0 AND ${t.lineTotalCents} = ${t.unitPriceCents} * ${t.quantity}`),
  ],
);

/**
 * 退菜记录（D34）。只追加：订单行保持下单时的样子，退了几份、为什么、谁、何时记在这里；
 * 「还剩几份」= 订单行数量 − 本表合计，账单、厨房、客人页面都按剩余份数算。
 * 「退的总数不超过点的数量」由数据库触发器保证（迁移 0025_order_cancellations，先锁订单行再合计）。
 */
export const orderLineCancellations = pgTable(
  "order_line_cancellations",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    lineId: integer("line_id")
      .notNull()
      .references(() => orderLines.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    reason: text("reason").$type<CancelReason>().notNull(),
    note: text("note"),
    // 退的时候这道菜出了没有：出了的要经理退，没出的厨房要看到并点「知道了」。
    served: boolean("served").notNull(),
    cancelledBy: integer("cancelled_by").references(() => staffUsers.id, { onDelete: "set null" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }).notNull().defaultNow(),
    // 同一次点按重试只退一次。
    requestKey: text("request_key").notNull(),
    // 厨房点过「知道了」的时刻。只对没出的菜有意义。
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("order_line_cancellations_line_key_uq").on(t.lineId, t.requestKey),
    index("order_line_cancellations_branch_idx").on(t.branchId, t.cancelledAt),
    index("order_line_cancellations_unseen_idx").on(t.branchId, t.lineId).where(sql`${t.acknowledgedAt} IS NULL AND NOT ${t.served}`),
    check("order_line_cancellations_quantity_valid", sql`${t.quantity} BETWEEN 1 AND 20`),
    check("order_line_cancellations_reason_valid", sql`${t.reason} IN (${sql.raw(CANCEL_REASONS.map((r) => `'${r}'`).join(", "))})`),
    check("order_line_cancellations_note_valid", sql`${t.note} IS NULL OR char_length(${t.note}) <= ${sql.raw(String(CANCEL_NOTE_MAX))}`),
  ],
);

/**
 * 食客在桌边发的请求（D31）：加水、需要帮忙、买单。resolved_at 为空 = 还在等人来；
 * resolution：done = 员工处理了，cancelled = 客人取消，closed = 关台时一并清掉。
 * 部分唯一索引保证同一桌同一种请求最多一个没处理的（连点、两部手机同时点都只算一次）。
 */
export const serviceRequests = pgTable(
  "service_requests",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ServiceKind>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: text("resolution").$type<"done" | "cancelled" | "closed">(),
    resolvedBy: integer("resolved_by").references(() => staffUsers.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("service_requests_one_open_uq").on(t.sessionId, t.kind).where(sql`${t.resolvedAt} IS NULL`),
    index("service_requests_session_idx").on(t.sessionId),
    index("service_requests_branch_open_idx").on(t.branchId).where(sql`${t.resolvedAt} IS NULL`),
    check("service_requests_kind_valid", sql`${t.kind} IN ('water', 'help', 'bill')`),
    check("service_requests_resolution_valid", sql`${t.resolution} IS NULL OR ${t.resolution} IN ('done', 'cancelled', 'closed')`),
    check("service_requests_resolved_match", sql`(${t.resolvedAt} IS NULL) = (${t.resolution} IS NULL)`),
  ],
);

/**
 * 叫服务员 / 撤回的顺序（M13）：每台手机（clientId）对每种请求记下办过的最大序号。
 * 被浏览器中断的旧请求晚到时序号更小，直接忽略，不会把撤回过的呼叫又叫起来。
 */
export const serviceRequestMarks = pgTable(
  "service_request_marks",
  {
    ...brandScope,
    sessionId: integer("session_id")
      .notNull()
      .references(() => tableSessions.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ServiceKind>().notNull(),
    clientId: text("client_id").notNull(),
    seq: integer("seq").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.kind, t.clientId] })],
);
