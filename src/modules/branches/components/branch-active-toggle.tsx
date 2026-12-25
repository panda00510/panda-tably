"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormSection } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { AffectedBookingsNotice, type AffectedBookings } from "./affected-bookings";

/** 停业 / 恢复营业。停业影响食客端，所以要先点一次再确认；恢复营业直接生效。 */
export function BranchActiveToggle({
  isActive,
  action,
}: {
  isActive: boolean;
  /** 返回名单 = 还有预订没确认过，没有改。 */
  action: (isActive: boolean, confirmed?: number[]) => Promise<AffectedBookings | null>;
}) {
  const t = useTranslations("BranchActive");
  const [confirming, setConfirming] = useState(false);
  const [affected, setAffected] = useState<AffectedBookings | null>(null);
  const [pending, startTransition] = useTransition();

  const apply = (next: boolean, confirmed?: number[]) =>
    startTransition(async () => {
      try {
        const unconfirmed = await action(next, confirmed);
        setAffected(unconfirmed);
        if (unconfirmed) return;
        toast.success(next ? t("reopened") : t("paused"));
        setConfirming(false);
      } catch {
        toast.error(t("failed"));
      }
    });

  return (
    <FormSection wide title={t("title")} description={t("hint")}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-md text-sm">{isActive ? t("activeBody") : t("pausedBody")}</p>
        {isActive ? (
          affected ? null : confirming ? (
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
      {isActive && affected && (
        <AffectedBookingsNotice
          affected={affected}
          pending={pending}
          backLabel={t("keepOpen")}
          confirmLabel={t("pauseAnyway")}
          onBack={() => {
            setAffected(null);
            setConfirming(false);
          }}
          onConfirm={() => apply(false, affected.ids)}
        />
      )}
    </FormSection>
  );
}
