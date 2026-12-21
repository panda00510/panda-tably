import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, smallint, text, time, uniqueIndex } from "drizzle-orm/pg-core";
import { brandScope, localizedText, timestamps } from "@/lib/db/columns";

/** 品牌级设置，每个品牌一行。brand_id 就是主键。 */
export const brandSettings = pgTable("brand_settings", {
  brandId: integer("brand_id").primaryKey().default(1),
  defaultLocale: text("default_locale").notNull().default("en"),
  // 后台菜单编辑器给哪些语种开页签；必须是代码里 routing.locales 的子集（service 读取时过滤）。
  supportedLocales: text("supported_locales").array().notNull().default(sql`ARRAY['en','zh']::text[]`),
  ...timestamps,
});

export const branches = pgTable(
  "branches",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    slug: text("slug").notNull(), // 用在订座链接里：/book/<slug>
    name: localizedText("name").notNull(),
    address: localizedText("address").notNull().default({}),
    phone: text("phone"),
    timezone: text("timezone").notNull().default("Asia/Singapore"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("branches_brand_slug_uq").on(t.brandId, t.slug),
    check("branches_slug_format", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
  ],
);

/** 每周营业时段。closes_at ≤ opens_at 表示跨午夜（见 hours.ts）。 */
export const branchHours = pgTable(
  "branch_hours",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    weekday: smallint("weekday").notNull(), // ISO：1=周一 … 7=周日
    opensAt: time("opens_at").notNull(),
    closesAt: time("closes_at").notNull(),
  },
  (t) => [
    index("branch_hours_branch_idx").on(t.branchId),
    check("branch_hours_weekday_range", sql`${t.weekday} BETWEEN 1 AND 7`),
    check("branch_hours_not_empty", sql`${t.opensAt} <> ${t.closesAt}`),
  ],
);

/**
 * 特殊日期：某一天休息（periods 为空数组）或临时改时段，整天替换当天的每周营业时段（见 hours.ts 的 resolveOpenIntervals）。
 * date 是门店本地日历日，用 date 类型（没有时区）；periods 是 [{opensAt:"HH:MM", closesAt:"HH:MM"}]，closesAt ≤ opensAt 表示营业到次日。
 */
export const branchSpecialDates = pgTable(
  "branch_special_dates",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    periods: jsonb("periods").$type<{ opensAt: string; closesAt: string }[]>().notNull().default([]),
    note: text("note").notNull().default(""),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("branch_special_dates_branch_date_uq").on(t.branchId, t.date),
    check("branch_special_dates_periods_valid", sql`jsonb_typeof(${t.periods}) = 'array' AND jsonb_array_length(${t.periods}) <= 4`),
    check("branch_special_dates_note_len", sql`char_length(${t.note}) <= 80`),
  ],
);
