import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { notFound } from "next/navigation";
import * as rootParams from "next/root-params";
import { defaultTimeZone, formats } from "./formats";
import { routing } from "./routing";

// 从 [locale] 根参数读语种（而不是 cookie/params），这样在 cacheComponents 下每个语种都能预渲染静态外壳。
// cookie / Accept-Language 的判断在 proxy 里完成，它把请求内部改写到 /[locale]/…。
export default getRequestConfig(async ({ locale }) => {
  if (!locale) {
    const param = await rootParams.locale();
    if (!hasLocale(routing.locales, param)) notFound();
    locale = param;
  }

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    formats,
    timeZone: defaultTimeZone,
  };
});
