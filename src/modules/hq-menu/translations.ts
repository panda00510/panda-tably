import type { LocalizedText } from "@/i18n/localized-text";

// 「未翻译」徽章的判定，服务端（列表页）和客户端（编辑器页签）共用，所以不依赖数据库。

const filled = (text: LocalizedText | undefined, locale: string) => Boolean(text?.[locale]?.trim());

/** 某段文字在别的语种有内容、在这个语种是空的，才算缺译；各语种都空（比如没写描述）不算。 */
export const isMissingIn = (text: LocalizedText | undefined, locale: string) =>
  !filled(text, locale) && Object.keys(text ?? {}).some((l) => filled(text, l));

type TextsOf = {
  name: LocalizedText;
  description?: LocalizedText;
  optionGroups?: { name: LocalizedText; options: { name: LocalizedText }[] }[];
};

/** 一道菜所有面向食客的文字：名称、描述、选项组名、选项名。 */
export const itemTexts = (item: TextsOf): LocalizedText[] => [
  item.name,
  item.description ?? {},
  ...(item.optionGroups ?? []).flatMap((g) => [g.name, ...g.options.map((o) => o.name)]),
];

/** 这些文字里有几处在该语种缺译。 */
export const missingCount = (texts: LocalizedText[], locale: string) => texts.filter((t) => isMissingIn(t, locale)).length;

/** 有缺译的语种。 */
export const missingLocales = <L extends string>(texts: LocalizedText[], locales: readonly L[]) =>
  locales.filter((l) => missingCount(texts, l) > 0);
