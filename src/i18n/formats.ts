import type { Formats } from "next-intl";

/**
 * 全站统一的数字与时间格式。页面里用 format.number(x, "price")、format.dateTime(d, "time")，不要每处自己拼 options。
 * 价格用窄符号（$6.80），这是新加坡日常写法；Intl 默认会显示成 "SGD 6.80"。
 */
export const formats = {
  number: {
    price: { style: "currency", currency: "SGD", currencyDisplay: "narrowSymbol" },
  },
  dateTime: {
    time: { hour: "numeric", minute: "2-digit" },
    // 桌态看板的小卡片里放不下「上午 / PM」，用 24 小时制。
    clock: { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
    date: { weekday: "short", day: "numeric", month: "short" },
  },
} satisfies Formats;

/**
 * 默认时区。本期所有门店都在新加坡；以后有跨时区门店时，按门店的 timezone 字段在调用处覆盖：
 * format.dateTime(d, "time", { timeZone: branch.timezone })
 */
export const defaultTimeZone = "Asia/Singapore";
