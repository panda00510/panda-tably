"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** 停业 / 恢复营业。停业影响食客端，所以要先点一次再确认；恢复营业直接生效。 */
export function BranchActiveToggle({ isActive, action }: { isActive: boolean; action: (isActive: boolean) => Promise<void> }) {
  const t = useTranslations("BranchActive");
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  const apply = (next: boolean) =>
    startTransition(async () => {
      try {
        await action(next);
        toast.success(next ? t("reopened") : t("paused"));
        setConfirming(false);
      } catch {
        toast.error(t("failed"));
      }
    });

  return (
    <section className="grid gap-x-10 gap-y-4 lg:grid-cols-[14rem_1fr]">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-4 sm:p-5">
        <p className="max-w-md text-sm">{isActive ? t("activeBody") : t("pausedBody")}</p>
        {isActive ? (
          confirming ? (
            <div className="flex gap-2">
              <Button variant="outline" className="h-10" disabled={pending} onClick={() => setConfirming(false)}>
                {t("keepOpen")}
              </Button>
              <Button variant="destructive" className="h-10" disabled={pending} onClick={() => apply(false)}>
                {t("confirmPause")}
              </Button>
            </div>
          ) : (
            <Button variant="outline" className="h-10" onClick={() => setConfirming(true)}>
              {t("pause")}
            </Button>
          )
        ) : (
          <Button className="h-10" disabled={pending} onClick={() => apply(true)}>
            {t("reopen")}
          </Button>
        )}
      </div>
    </section>
  );
}
