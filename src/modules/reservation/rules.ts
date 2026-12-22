import { z } from "zod";
import type { BookingRules } from "./availability";

/** 每个规则字段的合法范围（分钟 / 天 / 人）。数据库 check 约束用同样的数字（schema.ts），测试会核对两边一致。 */
export const RULE_LIMITS = {
  slotMinutes: { min: 5, max: 240 },
  durationMinutes: { min: 15, max: 480 },
  minLeadMinutes: { min: 0, max: 10080 },
  maxDaysAhead: { min: 0, max: 365 },
  minParty: { min: 1, max: 100 },
  maxParty: { min: 1, max: 100 },
  turnoverMinutes: { min: 0, max: 120 },
} as const;

export type RuleField = keyof typeof RULE_LIMITS;
export const RULE_FIELDS = Object.keys(RULE_LIMITS) as RuleField[];

/**
 * 门店还没保存过规则时的默认值（老板可改，见 ARCHITECTURE 第 18 节的假设）：
 * 30 分钟一格、每桌用餐 90 分钟、至少提前 1 小时、最多提前 30 天、1–10 人、清台缓冲 10 分钟（D1：0 分钟会让下一拨客人坐上没收拾的桌）。
 */
export const DEFAULT_BOOKING_RULES: Required<BookingRules> = {
  slotMinutes: 30,
  durationMinutes: 90,
  minLeadMinutes: 60,
  maxDaysAhead: 30,
  minParty: 1,
  maxParty: 10,
  turnoverMinutes: 10,
};

const field = (name: RuleField) => z.int().min(RULE_LIMITS[name].min).max(RULE_LIMITS[name].max);

export const bookingRulesSchema = z
  .object({
    slotMinutes: field("slotMinutes"),
    durationMinutes: field("durationMinutes"),
    minLeadMinutes: field("minLeadMinutes"),
    maxDaysAhead: field("maxDaysAhead"),
    minParty: field("minParty"),
    maxParty: field("maxParty"),
    turnoverMinutes: field("turnoverMinutes"),
  })
  .refine((r) => r.maxParty >= r.minParty, { path: ["maxParty"], message: "Max party size must be at least the min" });

export type BookingRulesInput = z.infer<typeof bookingRulesSchema>;

/** 客人在确认页自助改时间的次数上限（D28）。 */
export const MAX_GUEST_CHANGES = 3;
