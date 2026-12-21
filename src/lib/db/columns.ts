import { integer, jsonb, timestamp } from "drizzle-orm/pg-core";
import type { LocalizedText } from "@/i18n/localized-text";

/**
 * 每张业务表都要带的公共列。用法：
 *   pgTable("menu_items", { id: …, ...brandScope, name: localizedText("name").notNull(), ...timestamps })
 */

/**
 * 当前品牌。service 的查询都带上 brand_id = CURRENT_BRAND_ID，将来升级 SaaS 时把它换成从登录会话里取。
 * ponytail: 单品牌写死为 1，多租户时改为按请求传入。
 */
export const CURRENT_BRAND_ID = 1;

/** 多租户预留：本期单品牌，默认 1。将来升级 SaaS 时按它做隔离。 */
export const brandScope = {
  brandId: integer("brand_id").notNull().default(1),
};

/** 多语言内容：jsonb，形如 {"en": "Chicken Rice", "zh": "海南鸡饭"}。读取时用 localize() 回落。 */
export const localizedText = (name: string) => jsonb(name).$type<LocalizedText>();

/** 一律 timestamptz；门店本地时间在展示时按门店时区格式化。 */
export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};
