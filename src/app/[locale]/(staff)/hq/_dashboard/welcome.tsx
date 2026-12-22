import { Plus, Store } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { SETUP_STEPS } from "@/modules/branches";

/** 空数据库的第一屏：建第一家门店，之后要做哪几步。 */
export function Welcome() {
  const t = useTranslations("Dashboard.welcome");
  const steps = useTranslations("Setup.steps");
  return (
    <section className="mx-auto max-w-2xl rounded-2xl border bg-card p-6 text-center shadow-xs sm:p-10">
      <span aria-hidden className="mx-auto flex size-12 items-center justify-center rounded-2xl border border-primary/15 bg-brand-soft text-brand">
        <Store className="size-6" />
      </span>
      <h2 className="mt-4 text-lg font-semibold tracking-tight">{t("title")}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">{t("body")}</p>
      <ol className="mx-auto mt-5 flex max-w-lg flex-wrap justify-center gap-2">
        {SETUP_STEPS.map((s, i) => (
          <li key={s} className="rounded-lg border bg-background px-3 py-1 text-sm">
            <span className="mr-1.5 text-muted-foreground tabular-nums">{i + 1}</span>
            {steps(`${s}.title`)}
          </li>
        ))}
      </ol>
      <Button className="mt-6 h-11 px-5" nativeButton={false} render={<Link href="/hq/branches/new" />}>
        <Plus aria-hidden />
        {t("action")}
      </Button>
    </section>
  );
}
