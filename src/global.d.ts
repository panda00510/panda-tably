import type { formats } from "@/i18n/formats";
import type { routing } from "@/i18n/routing";
import type messages from "../messages/en.json";

// 让 t("…") 的键和 locale 参数在编译期就被检查。en.json 是文案键的唯一来源。
declare module "next-intl" {
  interface AppConfig {
    Locale: (typeof routing.locales)[number];
    Messages: typeof messages;
    Formats: typeof formats;
  }
}
