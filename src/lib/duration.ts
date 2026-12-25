// 时长按人说话的方式写（桌态看板、出单页共用）：45 分钟 / 3 小时 12 分 / 4 天 19 小时。文案在 messages 的 Duration 下。
import type { useTranslations } from "next-intl";

/** t 传 `useTranslations("Duration")`。不足一分钟和负数按 0 分钟算。short 给桌卡这种放不下「1 小时 17 分」的窄处。 */
export function formatDuration(t: ReturnType<typeof useTranslations<"Duration">>, totalMinutes: number, short = false): string {
  const m = Math.max(0, Math.floor(totalMinutes));
  if (m < 60) return t("minutes", { m });
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? t("hours", { h }) : t(short ? "hoursMinutesShort" : "hoursMinutes", { h, m: m % 60 });
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? t("days", { d }) : t("daysHours", { d, h: h % 24 });
}
