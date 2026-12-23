"use client";

import { Check, GlassWater, Hand, Receipt } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SERVICE_KINDS, type GuestRequest, type ServiceKind } from "../guest-types";
import { CloseSheetButton } from "./sheet-close";

const ICONS = { water: GlassWater, help: Hand, bill: Receipt } as const;

/** 叫服务员（D31）：加水、需要帮忙、买单。叫过的显示「马上过来」，可以撤回；处理完给一句回音。 */
export function ServiceSheet({
  open,
  onOpenChange,
  requests,
  owes,
  onAsk,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  requests: GuestRequest[];
  /** 已点的菜里有没有要付钱的；没有就不提供「买单」（叫过的仍列着，可以撤回）。 */
  owes: boolean;
  onAsk: (kind: ServiceKind, on: boolean) => void;
}) {
  const t = useTranslations("Guest.service");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" showCloseButton={false} className="max-h-[88dvh] gap-0 rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg">
        <CloseSheetButton />
        <SheetHeader className="border-b p-4 pr-16">
          <SheetTitle className="text-lg font-semibold">{t("title")}</SheetTitle>
          <SheetDescription>{t("body")}</SheetDescription>
        </SheetHeader>
        <ul className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {SERVICE_KINDS.filter((kind) => kind !== "bill" || owes || requests.some((r) => r.kind === "bill")).map((kind) => {
            const Icon = ICONS[kind];
            const status = requests.find((r) => r.kind === kind)?.status;
            return (
              <li key={kind} className="flex min-h-18 items-center gap-3 rounded-2xl border bg-card p-3">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand">
                  <Icon aria-hidden className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold">{t(`kind.${kind}`)}</p>
                  {status && (
                    <p role="status" className="flex items-center gap-1 text-sm text-muted-foreground">
                      {status === "done" && <Check aria-hidden className="size-4 shrink-0 text-brand" />}
                      {t(status === "waiting" ? "onTheWay" : "done")}
                    </p>
                  )}
                </div>
                {status === "waiting" ? (
                  <Button type="button" variant="ghost" onClick={() => onAsk(kind, false)} className="h-11 shrink-0 rounded-xl px-4" aria-label={t("cancelLabel", { what: t(`kind.${kind}`) })}>
                    {t("cancel")}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" onClick={() => onAsk(kind, true)} className="h-11 shrink-0 rounded-xl px-4" aria-label={t("callLabel", { what: t(`kind.${kind}`) })}>
                    {t(status === "done" ? "again" : "call")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
