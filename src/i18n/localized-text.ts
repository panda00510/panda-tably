import { routing, type Locale } from "./routing";

/**
 * 数据库里的多语言内容（菜名、描述、分类名…），存为 jsonb：{"en": "Chicken Rice", "zh": "海南鸡饭"}。
 * 键用 string 而不是 Locale：库里可能存着已下线语种或尚未在代码里启用的新语种，读取时不应报错。
 */
export type LocalizedText = Partial<Record<string, string>>;

/** 取当前语种的文字；缺译时依次回落到品牌默认语种、任意有值的语种，最后是空串。 */
export function localize(
  text: LocalizedText | null | undefined,
  locale: Locale,
  fallbackLocale: Locale = routing.defaultLocale,
): string {
  if (!text) return "";
  const hit = (key: string) => text[key]?.trim() || undefined;
  return hit(locale) ?? hit(fallbackLocale) ?? Object.keys(text).map(hit).find(Boolean) ?? "";
}

/** 后台「未翻译」徽章用：列出某条内容缺了哪些启用语种。 */
export function missingLocales(
  text: LocalizedText | null | undefined,
  locales: readonly Locale[] = routing.locales,
): Locale[] {
  return locales.filter((l) => !text?.[l]?.trim());
}

/** 语种名按界面语种显示：中文界面「英语」，英文界面「Chinese」。用于「英语名称」「缺：中文」这类标签。 */
export const languageName = (locale: string, uiLocale: string) =>
  new Intl.DisplayNames([uiLocale], { type: "language" }).of(locale) ?? locale;
