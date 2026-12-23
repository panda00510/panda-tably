import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { ANONYMISED_NAME } from "@/lib/anonymised";
import { brandScope, timestamps } from "@/lib/db/columns";
import { diningTables } from "@/modules/branch-tables/schema";
import { branches } from "@/modules/branches/schema";
import { tableSessions } from "@/modules/qr-ordering/schema";

/**
 * 每家门店一行订座规则；没有这一行就用代码里的默认值（rules.ts 的 DEFAULT_BOOKING_RULES）。
 * check 的数字要和 rules.ts 的 RULE_LIMITS 一致（测试里核对）。
 */
export const reservationRules = pgTable(
  "reservation_rules",
  {
    branchId: integer("branch_id")
      .primaryKey()
      .references(() => branches.id, { onDelete: "cascade" }),
    ...brandScope,
    slotMinutes: integer("slot_minutes").notNull().default(30),
    durationMinutes: integer("duration_minutes").notNull().default(90),
    minLeadMinutes: integer("min_lead_minutes").notNull().default(60),
    maxDaysAhead: integer("max_days_ahead").notNull().default(30),
    minParty: integer("min_party").notNull().default(1),
    maxParty: integer("max_party").notNull().default(10),
    turnoverMinutes: integer("turnover_minutes").notNull().default(10),
    ...timestamps,
  },
  (t) => [
    check("reservation_rules_slot", sql`${t.slotMinutes} BETWEEN 5 AND 240`),
    check("reservation_rules_duration", sql`${t.durationMinutes} BETWEEN 15 AND 480`),
    check("reservation_rules_lead", sql`${t.minLeadMinutes} BETWEEN 0 AND 10080`),
    check("reservation_rules_window", sql`${t.maxDaysAhead} BETWEEN 0 AND 365`),
    check("reservation_rules_party", sql`${t.minParty} BETWEEN 1 AND 100 AND ${t.maxParty} BETWEEN ${t.minParty} AND 100`),
    check("reservation_rules_turnover", sql`${t.turnoverMinutes} BETWEEN 0 AND 120`),
  ],
);

export const RESERVATION_STATUSES = ["confirmed", "seated", "completed", "cancelled", "no_show"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/**
 * 预订。占哪张桌不存在这里：桌台由 table_blocks（source = reservation，ref_id = 本表 id）表达，
 * 防撞单的排他约束也在那边。姓名和手机号直接存在预订上（当时填的快照）；会员（members 模块）按手机号对应，不存 member_id，创建时在同一个事务里 upsert 会员（M5.1）。
 * start_at / end_at 是客人看到的用餐时段；占桌长度还要加清台缓冲。
 */
export const reservations = pgTable(
  "reservations",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    guestName: text("guest_name").notNull(),
    /** E.164，如 +6591234567。 */
    phone: text("phone").notNull(),
    partySize: integer("party_size").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    status: text("status").$type<ReservationStatus>().notNull().default("confirmed"),
    /** 客人下单时的界面语种，通知按它选模板。 */
    locale: text("locale").notNull(),
    /** 客户端生成的幂等键：弱网重复提交只会得到同一条预订。 */
    idempotencyKey: text("idempotency_key").notNull(),
    /** 入座后开出的桌台会话（M3.5）。关台时据此把预订标为已完成；换桌后占用会换，但会话不变，所以链接放在会话上。 */
    sessionId: integer("session_id").references(() => tableSessions.id, { onDelete: "restrict" }),
    /** 食客填的备注（儿童椅、过敏等），选填，最长 200 字（D8）。 */
    note: text("note"),
    /**
     * 对外的预订编号（D19）：不可猜的随机串，用在 /book/r/<code> 确认页和以后的 WhatsApp 链接里。
     * 由数据库生成（gen_random_uuid 的前 24 位十六进制，约 90 位随机数）：任何写入路径都不会漏填，已有预订迁移时一并回填。
     * 自增 id 不对外。
     */
    publicCode: text("public_code").notNull().default(sql`substr(replace(gen_random_uuid()::text, '-', ''), 1, 24)`),
    /** 客人在确认页自助改过几次时间（D28，上限见 guest.ts 的 MAX_GUEST_CHANGES）；员工改时间不计。 */
    guestChanges: integer("guest_changes").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("reservations_idempotency_uq").on(t.brandId, t.idempotencyKey),
    uniqueIndex("reservations_public_code_uq").on(t.publicCode),
    index("reservations_branch_start_idx").on(t.branchId, t.startAt),
    index("reservations_session_idx").on(t.sessionId),
    index("reservations_phone_idx").on(t.brandId, t.phone, t.startAt),
    check("reservations_status_valid", sql`${t.status} IN ('confirmed', 'seated', 'completed', 'cancelled', 'no_show')`),
    check("reservations_party_valid", sql`${t.partySize} BETWEEN 1 AND 100`),
    check("reservations_range_valid", sql`${t.endAt} > ${t.startAt}`),
    check("reservations_note_len", sql`${t.note} IS NULL OR char_length(${t.note}) <= 200`),
  ],
);

export const WAITLIST_STATUSES = ["waiting", "seated", "left"] as const;
export type WaitStatus = (typeof WAITLIST_STATUSES)[number];

/**
 * 现场候位（D33）：门口等位的散客，按门店 + 营业日。
 * 个人数据只为叫号而存：离开「等待中」时手机号立即清掉；营业日过去后姓名和备注也清掉（waitlist.ts 的 purge）。
 */
export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    businessDate: date("business_date", { mode: "string" }).notNull(),
    name: text("name").notNull(),
    partySize: integer("party_size").notNull(),
    /** E.164，选填。 */
    phone: text("phone"),
    note: text("note"),
    status: text("status").$type<WaitStatus>().notNull().default("waiting"),
    /** 登记时告诉客人的预计等待分钟数；估不出为空。 */
    quotedMinutes: integer("quoted_minutes"),
    /** 入座的桌和开出的会话。 */
    tableId: integer("table_id").references(() => diningTables.id, { onDelete: "set null" }),
    sessionId: integer("session_id").references(() => tableSessions.id, { onDelete: "set null" }),
    /** 客户端幂等键：弱网重复提交只会登记一次。 */
    clientKey: text("client_key").notNull(),
    /** 入座或离开的时间。 */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("waitlist_client_key_uq").on(t.brandId, t.clientKey),
    index("waitlist_branch_date_idx").on(t.branchId, t.businessDate),
    // 还有东西要清的候位行（在等，或还带个人信息）。清理每次打开订座页都跑，只靠上面那个要把过去每一行读一遍。
    // 条件要和 waitlist.ts 的 stillWaiting / scrubbable 一致，不一致时数据库只是不用这个索引。
    index("waitlist_due_idx")
      .on(t.branchId, t.businessDate)
      .where(sql`${t.status} = 'waiting' OR ${t.name} <> ${sql.raw(`'${ANONYMISED_NAME}'`)} OR ${t.phone} IS NOT NULL OR ${t.note} IS NOT NULL`),
    check("waitlist_status_valid", sql`${t.status} IN ('waiting', 'seated', 'left')`),
    check("waitlist_party_valid", sql`${t.partySize} BETWEEN 1 AND 100`),
    check("waitlist_name_len", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check("waitlist_note_len", sql`${t.note} IS NULL OR char_length(${t.note}) <= 200`),
  ],
);
