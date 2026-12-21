import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { brandScope, timestamps } from "@/lib/db/columns";

/**
 * 会员：品牌内按手机号（E.164）唯一。订座成功时由 reservation 在同一个事务里 upsert（见 service.ts 的 upsertMember）。
 * 只存「身份」：姓名 / 语种取最近一次订座填的，first/last_seen_at 是第一次 / 最近一次成功订座的时间。
 * 到店、no-show、取消次数和消费**不存**：由预订（和点单）现算，避免计数和真实记录漂移（见 ARCHITECTURE 第 29 节）。
 * 预订不存 member_id：预订上的手机号已经是同一个 E.164，按 (brand_id, phone) 对即可，不冗余一份外键。
 */
export const members = pgTable(
  "members",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    /** E.164，如 +6591234567。 */
    phone: text("phone").notNull(),
    name: text("name").notNull(),
    locale: text("locale").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** 匿名化的时间（M6.3，PDPA）；null = 正常会员。匿名化后姓名是固定占位，手机号是墓碑号（anon:<id>）。 */
    anonymisedAt: timestamp("anonymised_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("members_brand_phone_uq").on(t.brandId, t.phone),
    index("members_last_seen_idx").on(t.brandId, t.lastSeenAt),
    // 正常会员必须是 E.164；匿名化的会员手机号必须是墓碑号（anon:<id>），两者不会混。
    check(
      "members_phone_e164",
      sql`(${t.anonymisedAt} IS NULL AND ${t.phone} ~ '^\\+[1-9][0-9]{7,14}$') OR (${t.anonymisedAt} IS NOT NULL AND ${t.phone} ~ '^anon:[0-9]+$')`,
    ),
  ],
);
