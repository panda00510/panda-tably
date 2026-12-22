"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import type { SetupProgress } from "../setup";

/** 桌态看板顶上的一行提醒：还差几步、下一步是什么。经理可以收起（清单还在设置里）。 */
export function SetupBanner({
  progress,
  nextHref,
  listHref,
  dismiss,
}: {
  progress: SetupProgress;
  nextHref: string;
  listHref: string;
  dismiss: () => Promise<void>;
}) {
  const t = useTranslations("Setup");
  const [hidden, setHidden] = useState(false);
  const [pending, startTransition] = useTransition();
  if (hidden || !progress.next) return null;

  const hide = () =>
    startTransition(async () => {
      setHidden(true);
      try {
        await dismiss();
      } catch {
        setHidden(false);
        toast.error(t("dismissFailed"));
      }
    });

  return (
    <section aria-label={t("title")} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-primary/20 bg-brand-soft/60 py-2 pr-2 pl-4">
      <p className="min-w-0 flex-1 basis-56 text-sm">
        <span className="font-semibold tabular-nums">{t("ready", { done: progress.done, total: progress.total })}</span>
        <span className="text-muted-foreground"> · {t("nextStep", { step: t(`steps.${progress.next}.title`) })}</span>
      </p>
      <div className="flex items-center gap-1">
        <Button className="h-11" nativeButton={false} render={<Link href={nextHref} />}>
          {t("continue")}
        </Button>
        <Button variant="ghost" className="h-11" nativeButton={false} render={<Link href={listHref} />}>
          {t("viewAll")}
        </Button>
        <Button variant="ghost" size="icon" className="size-11 text-muted-foreground" aria-label={t("dismiss")} title={t("dismiss")} disabled={pending} onClick={hide}>
          <X />
        </Button>
      </div>
    </section>
  );
}
