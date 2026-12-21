import { useLocale, useTranslations } from "next-intl";
import { languageName } from "@/i18n/localized-text";

/** 「缺：中文」徽章。没有缺译时不渲染。服务端和客户端组件都能用。 */
export function MissingTranslations({ locales }: { locales: string[] }) {
  const t = useTranslations("HqMenu");
  const ui = useLocale();
  if (locales.length === 0) return null;
  const languages = new Intl.ListFormat(ui, { type: "conjunction" }).format(locales.map((l) => languageName(l, ui)));
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-status-dining-soft px-2 text-xs font-medium text-status-dining-foreground">
      {t("missing", { languages })}
    </span>
  );
}
