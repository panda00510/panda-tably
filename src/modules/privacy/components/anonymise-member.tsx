"use client";

import { Check, EyeOff, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { anonymiseMemberAction, type AnonymiseActionResult } from "../actions";

/**
 * 会员详情页的「匿名化」按钮 + 二次确认面板（总部管理员）。不可逆，所以先说清楚会清什么、留什么，再点确认；
 * 还有进行中的预订时服务端会拒绝，面板里直接告诉用户去取消或做完它们。
 */
export function AnonymiseMember({ memberId }: { memberId: number }) {
  const t = useTranslations("Privacy");
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<Extract<AnonymiseActionResult, { ok: false }> | "failed" | null>(null);
  const [pending, startTransition] = useTransition();

  const change = (next: boolean) => {
    if (pending) return; // 提交中不让关，免得看不到结果
    setOpen(next);
    if (!next) setFailure(null);
  };

  const confirm = () =>
    startTransition(async () => {
      setFailure(null);
      try {
        const result = await anonymiseMemberAction(memberId);
        if (result.ok) {
          toast.success(t("done"));
          setOpen(false);
        } else setFailure(result);
      } catch {
        setFailure("failed");
      }
    });

  const message =
    failure === null
      ? null
      : failure === "failed"
        ? t("errors.failed")
        : failure.error === "live_bookings"
          ? t("errors.live_bookings", { count: failure.live ?? 0 })
          : t(`errors.${failure.error}`);

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)} className="text-destructive hover:text-destructive">
        <EyeOff aria-hidden />
        {t("button")}
      </Button>
      <Sheet open={open} onOpenChange={change}>
        <SheetContent side="right" closeLabel={t("close")} className="data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
          <SheetHeader className="pr-14">
            <SheetTitle>{t("title")}</SheetTitle>
            <SheetDescription>{t("body")}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-2">
            {message && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {message}
              </p>
            )}
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">{t("removedTitle")}</h3>
              <ul className="space-y-1.5 text-sm text-muted-foreground">
                {(["removed1", "removed2", "removed3"] as const).map((k) => (
                  <li key={k} className="flex items-start gap-2">
                    <X aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <span>{t(k)}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">{t("keptTitle")}</h3>
              <ul className="space-y-1.5 text-sm text-muted-foreground">
                {(["kept1", "kept2"] as const).map((k) => (
                  <li key={k} className="flex items-start gap-2">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span>{t(k)}</span>
                  </li>
                ))}
              </ul>
            </section>
            <p className="rounded-lg bg-muted px-3 py-2 text-sm font-medium">{t("irreversible")}</p>
          </div>
          <SheetFooter>
            <Button type="button" variant="destructive" disabled={pending} className="h-11" onClick={confirm}>
              {pending && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {t("confirm")}
            </Button>
            <Button type="button" variant="ghost" disabled={pending} className="h-11" onClick={() => change(false)}>
              {t("cancel")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
