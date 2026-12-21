import en from "../messages/en.json";
import zh from "../messages/zh.json";

export type Locale = "en" | "zh";
const all: Record<Locale, unknown> = { en, zh };

/** 取界面文案（和应用同一份 messages/*.json），简单占位符 {name} 直接替换；带复数 / 富文本的文案别用它。 */
export function msg(locale: Locale, key: string, vars: Record<string, string | number> = {}): string {
  const value = key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], all[locale]);
  if (typeof value !== "string") throw new Error(`messages/${locale}.json 没有 ${key}`);
  return value.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}

export const localeTag: Record<Locale, string> = { en: "en-US", zh: "zh-CN" };

/** 把带 {code} 之类占位符的文案变成正则，并取出占位符的值（如 "Table {code}" → /^Table (?<code>\S+)$/）。 */
export function pattern(locale: Locale, key: string, names: string[]): RegExp {
  const raw = msg(locale, key, Object.fromEntries(names.map((n) => [n, `\u0000${n}\u0000`])));
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\u0000(\w+)\u0000/g, "(?<$1>\\S+)")}$`);
}
