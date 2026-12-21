import { defineRouting } from "next-intl/routing";

// 新增语种：在 locales 里加一项，并新建 messages/<locale>.json（键必须与 en.json 一致，有测试守着）。
export const routing = defineRouting({
  locales: ["en", "zh"],
  defaultLocale: "en",
  // URL 永不带语种前缀：桌上 QR、WhatsApp 链接是固定地址。
  // 语种来自 NEXT_LOCALE cookie → Accept-Language → defaultLocale，由 proxy 内部改写到 [locale] 段。
  localePrefix: "never",
  localeCookie: { maxAge: 60 * 60 * 24 * 365 },
});

export type Locale = (typeof routing.locales)[number];
