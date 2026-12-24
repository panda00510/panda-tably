"use client";

import { Ban, Check, ChefHat, Minus, Plus, ReceiptText, RefreshCw, UserRound } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import { CANCEL_NOTE_MAX, CANCEL_REASONS, type CancelDishResult, type CancelInput, type CancelReason, type StaffOrderLine, type StaffOrdersView } from "../cancel-types";
import { newKey } from "./new-key";

const POLL_MS = 4000;

export type TableOrdersActions = {
  load: (sessionId: number) => Promise<StaffOrdersView>;
  cancel: (sessionId: number, input: CancelInput) => Promise<CancelDishResult>;
};

/**
 * 桌台面板里的「已点的菜」：每次下单一组，每道菜可以退（D34）。开着的时候每 4 秒对一次，厨房出菜、别人退菜都能看到。
 * footer 由外面给（返回、加菜）。
 */
export function TableOrders({ sessionId, tableCode, actions, footer }: { sessionId: number; tableCode: string; actions: TableOrdersActions; footer?: ReactNode }) {
  const t = useTranslations("TableOrders");
  const format = useFormatter();
  const [view, setView] = useState<StaffOrdersView | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const busy = useRef(false);
  const epoch = useRef(0); // 提交过之后，之前发出的读取结果作废

  const reload = useCallback(async () => {
    const sent = epoch.current;
    const next = await actions.load(sessionId).catch(() => null);
    if (sent !== epoch.current || busy.current) return;
    if (next) setView(next);
    setFailed(next === null);
  }, [actions, sessionId]);

  useEffect(() => {
    const tick = () => !document.hidden && void reload();
    tick();
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [reload]);

  /** 返回 false = 没送到（网络）：表单留着，用同一个 requestKey 重试只会退一次。 */
  const cancel = async (input: CancelInput) => {
    busy.current = true;
    epoch.current++;
    const r = await actions.cancel(sessionId, input).catch(() => null);
    busy.current = false;
    epoch.current++;
    if (!r) {
      toast.error(t("errors.network"));
      return false;
    }
    setView(r.view);
    setEditing(null);
    if (r.ok) toast.success(t("cancelledToast", { quantity: input.quantity }));
    else toast.error(t(`errors.${r.error}`));
    return true;
  };

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("title", { code: tableCode })}</SheetTitle>
        <SheetDescription>{t("description")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">
        {failed && (
          <div role="alert" className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <p>{t("loadFailed")}</p>
            <Button type="button" variant="outline" className="h-11" onClick={() => void reload()}>
              <RefreshCw aria-hidden />
              {t("retry")}
            </Button>
          </div>
        )}
        {!view && !failed && (
          <div aria-busy className="space-y-3">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        )}
        {view?.orders.length === 0 && (
          <div className="flex flex-col items-center rounded-2xl border border-dashed px-4 py-8 text-center">
            <ReceiptText aria-hidden className="size-6 text-muted-foreground" />
            <p className="mt-2 text-sm text-muted-foreground">{t("empty")}</p>
          </div>
        )}
        {view &&
          [...view.orders].reverse().map((o) => (
            <section key={o.seq} aria-labelledby={`staff-order-${o.seq}`} className="space-y-2">
              <h3 id={`staff-order-${o.seq}`} className="flex flex-wrap items-center gap-x-2 text-xs font-medium text-muted-foreground">
                <span>{t("round", { n: o.seq })}</span>
                <span className="tabular-nums">{format.dateTime(new Date(o.createdAt), "clock")}</span>
                {o.byStaff && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5">
                    <UserRound aria-hidden className="size-3" />
                    {t("byStaff")}
                  </span>
                )}
              </h3>
              <ul className="divide-y rounded-lg border bg-card">
                {o.lines.map((line) => (
                  <Line
                    key={line.id}
                    line={line}
                    canCancelServed={view.canCancelServed}
                    editing={editing === line.id}
                    onEdit={(on) => setEditing(on ? line.id : null)}
                    onCancel={cancel}
                  />
                ))}
              </ul>
            </section>
          ))}
      </div>
      {footer && <SheetFooter>{footer}</SheetFooter>}
    </>
  );
}

function Line({
  line,
  canCancelServed,
  editing,
  onEdit,
  onCancel,
}: {
  line: StaffOrderLine;
  canCancelServed: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onCancel: (input: CancelInput) => Promise<boolean>;
}) {
  const t = useTranslations("TableOrders");
  const tr = useTranslations("CancelReason");
  const locale = useLocale();
  const format = useFormatter();
  const name = localize(line.name, locale);
  const gone = line.remaining === 0;
  const extras = [...line.options.map((o) => localize(o.option, locale)), line.note && t("note", { note: line.note })].filter(Boolean).join(" · ");
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className={cn("text-sm font-medium break-words", gone && "text-muted-foreground line-through")}>
            <span className="mr-1.5 tabular-nums">{gone ? line.ordered : line.remaining}×</span>
            {name}
          </p>
          {extras && <p className="text-xs break-words text-muted-foreground">{extras}</p>}
          {!gone && (
            <p className={cn("mt-0.5 flex items-center gap-1 text-xs font-medium", line.served ? "text-brand" : "text-status-dining-foreground")}>
              {line.served ? <Check aria-hidden className="size-3" /> : <ChefHat aria-hidden className="size-3" />}
              {t(line.served ? "served" : "cooking")}
            </p>
          )}
          {line.cancellations.map((c) => (
            <p key={c.id} className="mt-0.5 flex items-start gap-1 text-xs break-words text-destructive">
              <Ban aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="min-w-0">
                {[t("cancelledCount", { count: c.quantity }), tr(c.reason), c.note, format.dateTime(new Date(c.at), "clock")].filter(Boolean).join(" · ")}
              </span>
            </p>
          ))}
          {!gone && line.served && !canCancelServed && <p className="mt-0.5 text-xs text-muted-foreground">{t("needsManager")}</p>}
        </div>
        {!gone && !editing && (!line.served || canCancelServed) && (
          <Button type="button" variant="outline" aria-label={t("cancelLabel", { name })} onClick={() => onEdit(true)} className="h-11 shrink-0 px-3 text-destructive">
            {t("cancel")}
          </Button>
        )}
      </div>
      {!gone && editing && <CancelForm line={line} name={name} onClose={() => onEdit(false)} onSubmit={onCancel} />}
    </li>
  );
}

function CancelForm({ line, name, onClose, onSubmit }: { line: StaffOrderLine; name: string; onClose: () => void; onSubmit: (input: CancelInput) => Promise<boolean> }) {
  const t = useTranslations("TableOrders");
  const tr = useTranslations("CancelReason");
  // 打开表单时看到的份数和键：期间别人先退了，服务端按「changed」拒绝，不会把同一份退两次。
  const [opened] = useState(() => ({ remaining: line.remaining, key: newKey() }));
  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState<CancelReason | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const missingNote = reason === "other" && note.trim() === "";
  const max = Math.min(opened.remaining, line.remaining);
  const n = Math.min(quantity, Math.max(1, max));

  const submit = async () => {
    if (!reason || missingNote) return;
    setSending(true);
    await onSubmit({ lineId: line.id, quantity: n, expectedRemaining: opened.remaining, reason, note, requestKey: opened.key });
    setSending(false);
  };

  return (
    <form
      aria-label={t("cancelLabel", { name })}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="mt-3 space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
    >
      {opened.remaining > 1 && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t("howMany")}</span>
          <div role="group" aria-label={t("howMany")} className="flex items-center rounded-lg border bg-background">
            <Button type="button" variant="ghost" className="size-11" aria-label={t("fewer")} disabled={n <= 1} onClick={() => setQuantity(n - 1)}>
              <Minus aria-hidden />
            </Button>
            <span aria-live="polite" className="min-w-8 text-center font-semibold tabular-nums">
              {n}
            </span>
            <Button type="button" variant="ghost" className="size-11" aria-label={t("more")} disabled={n >= max} onClick={() => setQuantity(n + 1)}>
              <Plus aria-hidden />
            </Button>
          </div>
        </div>
      )}
      <fieldset className="space-y-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t("reason")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {CANCEL_REASONS.map((r) => (
            <label
              key={r}
              className={cn(
                "flex min-h-11 cursor-pointer items-center rounded-lg border bg-background px-3 text-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                reason === r && "border-primary bg-brand-soft font-medium text-brand",
              )}
            >
              <input type="radio" name={`reason-${line.id}`} checked={reason === r} onChange={() => setReason(r)} className="sr-only" />
              {tr(r)}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">{t(reason === "other" ? "noteRequired" : "noteOptional")}</span>
        <Input value={note} maxLength={CANCEL_NOTE_MAX} onChange={(e) => setNote(e.target.value)} className="h-11 bg-background text-base md:text-sm" />
      </label>
      <div className="flex gap-2">
        <Button type="button" variant="ghost" className="h-11" onClick={onClose}>
          {t("keep")}
        </Button>
        <Button type="submit" variant="destructive" className="h-11 flex-1" disabled={!reason || missingNote || sending}>
          {t("confirm", { quantity: n })}
        </Button>
      </div>
    </form>
  );
}
