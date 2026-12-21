import { addDays } from "@/lib/time";

/** 日期条最多展示几天（含今天）；更远的日子用「其他日期」选择。 */
export const STRIP_DAYS = 14;

/** 日期条上的日子：今天起连续几天，不超过订座规则允许的最远天数。 */
export function stripDates(today: string, maxDaysAhead: number): string[] {
  const count = Math.min(maxDaysAhead + 1, STRIP_DAYS);
  return Array.from({ length: count }, (_, i) => addDays(today, i));
}

/**
 * 日历日（"YYYY-MM-DD"，门店本地）→ 可格式化的 Date。日历日没有时区：取 UTC 正午，并且**一律用 timeZone: "UTC" 格式化**，
 * 这样无论浏览器在哪个时区，显示的都是门店那一天。
 */
export function calendarDay(date: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** 浏览器里生成幂等键：getRandomValues 在非 HTTPS 页面（局域网调试）也能用，randomUUID 不行。 */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `bk-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** 午市 / 晚市分组：门店本地 03:00–16:00 算午市，其余（含跨午夜的 00:30）算晚市。 */
export const isLunch = (minutesOfDay: number) => minutesOfDay >= 180 && minutesOfDay < 960;
