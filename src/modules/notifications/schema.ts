import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { brandScope, timestamps } from "@/lib/db/columns";

export const OUTBOX_CHANNELS = ["whatsapp"] as const;
export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];
/** pending = 等待投递（含等待重试）；sent = 已交给渠道；dead = 重试用尽、永久失败（需要人工看），或订座时间已过没发（last_error 以 expired 开头，不用处理）。 */
export const OUTBOX_STATUSES = ["pending", "sent", "dead"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/**
 * 通知发件箱（transactional outbox）：业务事务里插一行，worker 另外投递。
 * 这样「预订写成功但通知丢了」和「通知发出去了但预订回滚了」都不会发生。
 * 存的是模板名 + 参数，不是成品文案：文案在投递时按 locale 渲染。
 */
export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    channel: text("channel").$type<OutboxChannel>().notNull(),
    /** 收件人，WhatsApp 渠道是 E.164 手机号。 */
    recipient: text("recipient").notNull(),
    template: text("template").notNull(),
    locale: text("locale").notNull(),
    params: jsonb("params").$type<Record<string, string | number>>().notNull(),
    /** 同一件事只入队一次，如 "reservation:123:confirmed"。 */
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").$type<OutboxStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** 渠道返回的消息 id，入站状态回调靠它对上号。 */
    providerMessageId: text("provider_message_id"),
    /** 渠道回调报告的最新状态（delivered / read / failed…），只记录，不影响 status。 */
    providerStatus: text("provider_status"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("notification_outbox_dedupe_uq").on(t.brandId, t.dedupeKey),
    // worker 只扫待投递的行。
    index("notification_outbox_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("notification_outbox_provider_msg_idx").on(t.providerMessageId),
    check("notification_outbox_channel_valid", sql`${t.channel} IN ('whatsapp')`),
    check("notification_outbox_status_valid", sql`${t.status} IN ('pending', 'sent', 'dead')`),
    check("notification_outbox_attempts_valid", sql`${t.attempts} >= 0`),
  ],
);
