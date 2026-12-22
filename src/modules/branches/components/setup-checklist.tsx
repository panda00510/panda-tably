import { Check, ChevronRight, Circle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { SetupProgress, SetupStep } from "../setup";

/** 开店清单本体：进度条 + 每一步一行，整行点过去办。 */
export function SetupChecklist({ progress, hrefs }: { progress: SetupProgress; hrefs: Record<SetupStep, string> }) {
  const t = useTranslations("Setup");
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-xs">
      <div className="space-y-2 border-b p-4 sm:px-5">
        <p className="text-sm font-semibold tabular-nums">{t("ready", { done: progress.done, total: progress.total })}</p>
        <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
        </div>
      </div>
      <ol className="divide-y">
        {progress.steps.map((s) => (
          <li key={s.id}>
            <Link
              href={hrefs[s.id]}
              data-step={s.id}
              data-done={s.done}
              className={cn(
                "flex min-h-14 items-center gap-3 px-4 py-3 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted sm:px-5",
                s.id === progress.next && "bg-brand-soft/50",
              )}
            >
              {s.done ? (
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check aria-hidden className="size-3.5" />
                </span>
              ) : (
                <Circle aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {t(`steps.${s.id}.title`)}
                  <span className="sr-only">{s.done ? t("done") : t("todo")}</span>
                </span>
                <span className="block text-sm text-muted-foreground">{t(`steps.${s.id}.body`)}</span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
