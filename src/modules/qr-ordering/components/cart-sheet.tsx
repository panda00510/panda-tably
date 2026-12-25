"use client";

import { Ban, Check, ChefHat, Minus, Plus, Receipt, ReceiptText, ShoppingBasket, TriangleAlert, Trash2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import type { Locale } from "@/i18n/routing";
import type { OrderedOption } from "../schema";
import type { DisplayLine, GuestStore, GuestView } from "./guest-store";
import { CloseSheetButton } from "./sheet-close";
import { Totals, useQuote } from "./totals";
import { useMoney } from "./use-money";

export type SheetTab = "cart" | "ordered";

const optionSummary = (options: OrderedOption[], locale: Locale) =>
  options.map((o) => localize(o.option, locale)).join(" · ");

/** 底部弹层：购物车（同桌共用）和「已点」两个标签。 */
export function CartSheet({
  token,
  open,
  onOpenChange,
  tab,
  onTab,
  tableCode,
  view,
  store,
}: {
  token: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SheetTab;
  onTab: (tab: SheetTab) => void;
  tableCode: string;
  view: GuestView;
  store: GuestStore;
}) {
  const t = useTranslations("Guest");
  const sent = view.submit.phase === "sent" ? view.submit : null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        // 矮屏（手机横过来）上页眉和页脚就占满了：整个弹层能滚，列表至少留一截，「发送到厨房」不会被挤出屏幕。
        className="max-h-[88dvh] min-h-[min(26rem,88dvh)] gap-0 overflow-y-auto overscroll-contain rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg"
      >
        <div aria-hidden className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/20" />
        <CloseSheetButton />
        <SheetHeader className="gap-3 border-b p-4 pr-16 pb-0">
          <div>
            <SheetTitle className="text-lg font-semibold">{tab === "cart" ? t("cartTitle") : t("orderedTitle")}</SheetTitle>
            <SheetDescription>{tab === "cart" ? t("cartShared", { table: tableCode }) : t("orderedSub")}</SheetDescription>
          </div>
          <div role="tablist" aria-label={t("cartTitle")} className="-mb-px flex gap-5">
            <TabButton active={tab === "cart"} onClick={() => onTab("cart")}>
              {t("cartTab")}
              {view.count > 0 && <span className="ml-1.5 rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{view.count}</span>}
            </TabButton>
            <TabButton active={tab === "ordered"} onClick={() => onTab("ordered")}>
              {t("orderedTab")}
            </TabButton>
          </div>
        </SheetHeader>

        {tab === "ordered" ? (
          <OrderedList token={token} view={view} store={store} />
        ) : sent ? (
          <SentPanel seq={sent.seq} onKeep={() => onOpenChange(false)} onSeeOrdered={() => onTab("ordered")} />
        ) : (
          <CartPane token={token} view={view} store={store} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "flex h-11 min-w-11 items-center justify-center border-b-2 text-sm font-semibold outline-none transition-colors focus-visible:text-primary",
        active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function CartPane({ token, view, store }: { token: string; view: GuestView; store: GuestStore }) {
  const t = useTranslations("Guest");
  const quote = useQuote(token, view.subtotalCents);
  const phase = view.submit;
  const blocked = view.problemCount > 0;
  const sending = phase.phase === "sending";

  return (
    <>
      <div className="min-h-28 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {phase.phase === "stale" && view.lines.length > 0 && <Banner tone="info" title={t("stale.title")}>{t("stale.body")}</Banner>}
        {(phase.phase === "empty" || (phase.phase === "stale" && view.lines.length === 0)) && <Banner tone="info" title={t("emptied.title")}>{t("emptied.body")}</Banner>}
        {phase.phase === "price_changed" && <Banner tone="warn" title={t("cartRepriced.title")}>{t("cartRepriced.body")}</Banner>}
        {phase.phase === "lines_unavailable" && <Banner tone="warn" title={t("linesUnavailable.title")}>{t("linesUnavailable.body")}</Banner>}
        {phase.phase === "error" && (
          <Banner tone="warn" title={t(phase.kind === "network" ? "submitError.networkTitle" : "submitError.otherTitle")}>
            {phase.kind === "network"
              ? t("submitError.networkBody")
              : phase.kind === "rate_limited"
                ? t("notice.rate_limited", { seconds: phase.seconds ?? 5 })
                : t("notice.invalid")}
            {phase.kind === "network" && (
              <Button type="button" variant="outline" onClick={() => location.reload()} className="mt-2 flex h-11 rounded-xl px-4">
                {t("reload")}
              </Button>
            )}
          </Banner>
        )}

        {view.lines.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <ShoppingBasket aria-hidden className="size-6" />
            </div>
            <h3 className="mt-4 text-base font-semibold">{t("cartEmpty.title")}</h3>
            <p className="mt-1 max-w-xs text-sm text-muted-foreground">{t("cartEmpty.body")}</p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {view.lines.map((line) => (
              <LineRow key={line.id} line={line} locked={sending} store={store} />
            ))}
          </ul>
        )}
      </div>

      <SheetFooter className="gap-3 border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {view.subtotalCents > 0 && (
          <>
            <Totals subtotalCents={view.subtotalCents} quote={quote} totalLabel={t("estimatedTotal")} />
            <p className="text-xs text-muted-foreground">{t("estimateNote")}</p>
          </>
        )}
        {blocked && (
          <p role="status" className="text-sm text-destructive">
            {t("removeUnavailable")}
          </p>
        )}
        <Button
          type="button"
          size="lg"
          disabled={view.count === 0 || blocked || view.busy || sending}
          onClick={() => void store.submit()}
          className="h-12 w-full rounded-xl px-4 text-base shadow-sm"
        >
          {sending ? t("sending") : phase.phase === "price_changed" ? t("sendNewPrice") : t("send")}
        </Button>
      </SheetFooter>
    </>
  );
}

/** locked：这一单正在发送，改了也下不出去，按钮先停用。 */
function LineRow({ line, locked, store }: { line: DisplayLine; locked: boolean; store: GuestStore }) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const money = useMoney();
  const name = localize(line.name, locale);
  const extras = optionSummary(line.options, locale);
  const problem = line.problem;

  return (
    <li className={cn("rounded-2xl border bg-card p-3", (problem || line.flagged) && "border-destructive/40 bg-destructive/5", line.pending && "opacity-70")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn("text-base leading-snug font-semibold break-words", problem && "text-muted-foreground")}>{name}</p>
          {extras && <p className="mt-0.5 text-sm text-muted-foreground">{extras}</p>}
          {line.note && <p className="mt-0.5 text-sm break-words text-muted-foreground">{t("noteLine", { note: line.note })}</p>}
        </div>
        {line.unitPriceCents !== null && <p className="shrink-0 text-base font-semibold tabular-nums">{money(line.unitPriceCents * line.quantity)}</p>}
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-3">
        {problem ? (
          <>
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-destructive">
              <TriangleAlert aria-hidden className="size-4 shrink-0" />
              {t(`problem.${problem}`)}
            </p>
            <Button type="button" variant="outline" disabled={locked} onClick={() => store.setLineQuantity(line.id, 0)} className="h-11 shrink-0 gap-1.5 rounded-xl px-3.5 text-sm">
              <Trash2 aria-hidden />
              {t("remove")}
              <span className="sr-only"> {name}</span>
            </Button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{line.pending ? t("adding") : line.unitPriceCents !== null && `${money(line.unitPriceCents)} × ${line.quantity}`}
              {line.wasCents !== null && <span className="block font-medium text-foreground">{t("wasPrice", { price: money(line.wasCents) })}</span>}
            </p>
            <div role="group" aria-label={name} className="flex items-center rounded-xl border bg-background shadow-xs">
              <button
                type="button"
                aria-label={line.quantity === 1 ? t("removeLine", { name }) : t("fewer", { name })}
                disabled={line.pending || locked}
                onClick={() => store.changeLine(line.id, -1)}
                className="flex size-11 items-center justify-center rounded-xl transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
              >
                {line.quantity === 1 ? <Trash2 aria-hidden className="size-4 text-destructive" /> : <Minus aria-hidden className="size-4" />}
              </button>
              <span key={line.quantity} aria-live="polite" className="min-w-7 text-center text-base font-semibold tabular-nums animate-pop-bump">
                {line.quantity}
              </span>
              <button
                type="button"
                aria-label={t("more", { name })}
                disabled={line.pending || locked || line.quantity >= 20}
                onClick={() => store.changeLine(line.id, 1)}
                className="flex size-11 items-center justify-center rounded-xl transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
              >
                <Plus aria-hidden className="size-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

function Banner({ tone, title, children }: { tone: "info" | "warn"; title: string; children: ReactNode }) {
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={cn(
        "flex gap-3 rounded-2xl border p-3.5 text-sm",
        tone === "warn" ? "border-destructive/30 bg-destructive/5" : "border-status-dining/40 bg-status-dining-soft",
      )}
    >
      <TriangleAlert aria-hidden className={cn("mt-0.5 size-5 shrink-0", tone === "warn" ? "text-destructive" : "text-status-dining-foreground")} />
      <div className="min-w-0 space-y-0.5">
        <p className="font-semibold">{title}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

function SentPanel({ seq, onKeep, onSeeOrdered }: { seq: number; onKeep: () => void; onSeeOrdered: () => void }) {
  const t = useTranslations("Guest");
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 py-10 text-center">
      <div className="flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand animate-in zoom-in-75 motion-reduce:animate-none">
        <Check aria-hidden className="size-8" strokeWidth={2.5} />
      </div>
      <div className="space-y-1.5">
        <h3 className="text-xl font-semibold" role="status">
          {t("sent.title", { seq })}
        </h3>
        <p className="mx-auto max-w-xs text-sm text-muted-foreground">{t("sent.body")}</p>
      </div>
      <div className="flex w-full max-w-xs flex-col gap-2">
        <Button type="button" size="lg" onClick={onKeep} className="h-12 rounded-xl text-base">
          {t("keepOrdering")}
        </Button>
        <Button type="button" size="lg" variant="outline" onClick={onSeeOrdered} className="h-12 rounded-xl text-base">
          {t("seeOrdered")}
        </Button>
      </div>
    </div>
  );
}

function OrderedList({ token, view, store }: { token: string; view: GuestView; store: GuestStore }) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const format = useFormatter();
  const money = useMoney();
  const subtotal = view.orders.reduce((n, o) => n + o.subtotalCents, 0);
  const quote = useQuote(token, subtotal);
  const billAsked = view.requests.some((r) => r.kind === "bill" && r.status === "waiting");

  if (view.orders.length === 0)
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <ReceiptText aria-hidden className="size-6" />
        </div>
        <h3 className="mt-4 text-base font-semibold">{t("orderedEmpty.title")}</h3>
        <p className="mt-1 max-w-xs text-sm text-muted-foreground">{t("orderedEmpty.body")}</p>
      </div>
    );

  return (
    <>
      {/* 这一列里没有可聚焦的东西，不给它焦点的话键盘滚不动 */}
      <div tabIndex={0} role="region" aria-label={t("orderedTitle")} className="min-h-28 flex-1 space-y-4 overflow-y-auto px-4 py-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
        {[...view.orders].reverse().map((o) => {
          // 整行退掉的菜不参与「上了几道」。
          const live = o.lines.filter((l) => l.quantity > 0);
          const served = live.filter((l) => l.served).length;
          // 上了一部分：票头写「已上 2/5」，并在上了的菜后面打勾。
          const partial = o.status === "submitted" && served > 0;
          return (
          <section key={o.seq} aria-labelledby={`order-${o.seq}`} className="rounded-2xl border bg-card">
            <header className="flex items-center justify-between gap-3 border-b px-3.5 py-2.5">
              <div>
                <h3 id={`order-${o.seq}`} className="text-sm font-semibold">
                  {t("orderNo", { seq: o.seq })}
                </h3>
                <p className="text-xs text-muted-foreground tabular-nums">{format.dateTime(new Date(o.createdAt), "time")}</p>
              </div>
              <span
                className={cn(
                  "flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                  o.status === "served" ? "bg-brand-soft text-brand" : o.status === "cancelled" ? "bg-destructive/10 text-destructive" : "bg-status-dining-soft text-status-dining-foreground",
                )}
              >
                {o.status === "served" ? (
                  <Check aria-hidden className="size-3" />
                ) : o.status === "cancelled" ? (
                  <Ban aria-hidden className="size-3" />
                ) : (
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-status-dining opacity-75 motion-reduce:animate-none" />
                    <span className="relative inline-flex size-2 rounded-full bg-status-dining" />
                  </span>
                )}
                {o.status === "submitted" && <ChefHat aria-hidden className="size-3" />}
                {partial ? t("status.partial", { done: served, total: live.length }) : t(`status.${o.status}`)}
              </span>
            </header>
            <ul className="divide-y px-3.5">
              {o.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className={cn("font-medium break-words", l.quantity === 0 && "text-muted-foreground line-through")}>
                      <span className="mr-1.5 tabular-nums text-muted-foreground">{l.quantity || l.cancelled}×</span>
                      {localize(l.name, locale)}
                    </p>
                    {l.options.length > 0 && <p className="mt-0.5 pl-6 text-muted-foreground">{optionSummary(l.options, locale)}</p>}
                    {l.note && <p className="mt-0.5 pl-6 break-words text-muted-foreground">{t("noteLine", { note: l.note })}</p>}
                    {l.cancelled > 0 && (
                      <p className="mt-0.5 flex items-center gap-1 pl-6 text-xs font-medium text-destructive">
                        <Ban aria-hidden className="size-3" />
                        {l.quantity === 0 ? t("lineCancelled") : t("lineCancelledSome", { count: l.cancelled })}
                      </p>
                    )}
                    {l.quantity === 0 ? null : l.served ? (
                      <p className="mt-0.5 flex items-center gap-1 pl-6 text-xs font-medium text-brand">
                        <Check aria-hidden className="size-3" />
                        {t("lineServed")}
                      </p>
                    ) : (
                      <p className="mt-0.5 flex items-center gap-1 pl-6 text-xs font-medium text-status-dining-foreground">
                        <ChefHat aria-hidden className="size-3" />
                        {t("lineCooking")}
                      </p>
                    )}
                  </div>
                  <p className={cn("shrink-0 tabular-nums", l.quantity === 0 && "text-muted-foreground")}>{money(l.lineTotalCents)}</p>
                </li>
              ))}
            </ul>
          </section>
          );
        })}
      </div>
      <SheetFooter className="gap-3 border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="space-y-1.5">
          <p className="text-sm font-semibold">{t("billSoFar")}</p>
          <Totals subtotalCents={subtotal} quote={quote} totalLabel={t("billTotal")} />
        </div>
        {/* 应收 $0（全退了）时不提买单；已经叫过的仍显示「马上过来」。 */}
        {billAsked ? (
          <p role="status" className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand-soft px-3 text-center text-sm font-medium text-brand">
            <Check aria-hidden className="size-4 shrink-0" />
            {t("billAsked")}
          </p>
        ) : subtotal === 0 ? null : (
          <Button type="button" variant="outline" size="lg" onClick={() => store.service("bill", true)} className="h-12 w-full rounded-xl text-base">
            <Receipt aria-hidden />
            {t("askBill")}
          </Button>
        )}
      </SheetFooter>
    </>
  );
}
