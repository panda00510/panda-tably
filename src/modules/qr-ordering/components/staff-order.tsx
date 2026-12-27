"use client";

import { MessageSquarePlus, Minus, Plus, RefreshCw, Search, Send, TriangleAlert, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { SessionExpired } from "@/components/session-expired";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { localize, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { postJson } from "@/lib/post-json";
import { cn } from "@/lib/utils";
import { checkSelection, NOTE_MAX, type GuestCategory, type GuestDish } from "../guest-types";
import type { StaffOrderItem, StaffOrderResult } from "../staff-order-types";
import { DishSheet } from "./dish-sheet";
import { retrying } from "./guest-store";
import { NO_FILTERS, visibleMenu } from "./menu-filter";
import { newKey } from "@/lib/new-key";
import { useMoney } from "./use-money";

export type StaffOrderActions = {
  menu: () => Promise<GuestCategory[]>;
};

/** name：挑菜时记下。下架、归档后这道菜从菜单里消失，被拒时还得说得出是哪一道。 */
type Pick = StaffOrderItem & { id: string; name?: LocalizedText; why?: "unavailable" | "soldOut" | "badOptions" };
/** locked：发出去了但还没拿到明确结果（可能已经下到厨房），只能原样重发。 */
type Draft = { picks: Pick[]; key: string; locked?: boolean };

// 没发出去的挑选按会话留着（sessionStorage，隐私模式等用不了时退回内存）：面板误关、整页刷新后还在；
// 锁住的那份连同幂等键一起留着，原样重发不会下两次。
const drafts = new Map<number, Draft>();
const draftKey = (sessionId: number) => `staff-order:${sessionId}`;

function readDraft(sessionId: number): Draft | undefined {
  try {
    const raw = sessionStorage.getItem(draftKey(sessionId));
    if (raw) return JSON.parse(raw) as Draft;
  } catch {}
  return drafts.get(sessionId);
}

function writeDraft(sessionId: number, draft: Draft | null): void {
  if (draft) drafts.set(sessionId, draft);
  else drafts.delete(sessionId);
  try {
    if (draft) sessionStorage.setItem(draftKey(sessionId), JSON.stringify(draft));
    else sessionStorage.removeItem(draftKey(sessionId));
  } catch {}
}

export type StaffOrderDraft = Draft;

/** 发送拿到服务端结果后的收尾（和 React 无关，可单测）：面板在途中关掉时只清/解锁草稿并弹提示，不调 onSent 抢走当前面板。 */
export function settleStaffOrder(
  sessionId: number,
  draft: Draft,
  r: StaffOrderResult,
  mounted: boolean,
  cb: {
    setDraft: (d: Draft) => void;
    onSent: () => void;
    onToastSent: () => void;
    onUnavailable: (bad: { index: number; why: "unavailable" | "soldOut" | "badOptions" }[]) => void;
    onToastFail: (reason: Exclude<StaffOrderResult, { ok: true }>["reason"]) => void;
    nextKey: () => string;
  },
) {
  if (r.ok || r.reason === "closed" || r.reason === "not_found") {
    writeDraft(sessionId, null);
    if (mounted) cb.setDraft({ picks: [], key: cb.nextKey() });
  } else {
    const unlocked = { ...draft, locked: false };
    writeDraft(sessionId, unlocked);
    if (mounted) cb.setDraft(unlocked);
  }
  if (r.ok) {
    cb.onToastSent();
    if (mounted) cb.onSent();
    return;
  }
  if (r.reason === "unavailable") {
    if (mounted) cb.onUnavailable(r.bad);
    cb.onToastFail("unavailable");
    return;
  }
  cb.onToastFail(r.reason);
}

export { readDraft as readStaffOrderDraft, writeDraft as writeStaffOrderDraft };

/**
 * 员工代点（D35）：左边挑菜（搜索、分类），右边是这一单；没有选项的菜点一下就加一份，有选项的开和客人一样的详情弹层。
 * 窄屏（手机）两块轮流显示。售罄和价格的规则、服务端计价都和客人扫码一样；被拒时已挑的菜保留，标出点不了的。
 */
export function StaffOrderPicker({
  sessionId,
  tableCode,
  submitUrl,
  actions,
  onSent,
  onBack,
}: {
  sessionId: number;
  tableCode: string;
  /** 下单接口（POST，可中断、有超时）。 */
  submitUrl: string;
  actions: StaffOrderActions;
  /** 下单成功。 */
  onSent: () => void;
  onBack: () => void;
}) {
  const t = useTranslations("StaffOrder");
  const tg = useTranslations("Guest");
  const locale = useLocale() as Locale;
  const money = useMoney();
  const [menu, setMenu] = useState<GuestCategory[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft>(() => readDraft(sessionId) ?? { picks: [], key: newKey() });
  const [showPicks, setShowPicks] = useState(false); // 只在窄屏有用
  const [dishId, setDishId] = useState<number | null>(null);
  const [dishOpen, setDishOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [expired, setExpired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const picks = draft.picks;
  useEffect(() => writeDraft(sessionId, picks.length > 0 ? draft : null), [sessionId, draft, picks.length]);
  /** 改了内容 = 换一单，换新的幂等键。锁着的时候不给改：换了键，前面那单会再下一遍。 */
  const change = (next: (picks: Pick[]) => Pick[]) => setDraft((d) => (d.locked ? d : { picks: next(d.picks), key: newKey() }));

  const loadMenu = useCallback(async () => {
    const next = await actions.menu().catch(() => null);
    if (next) setMenu(next);
    setFailed(next === null);
  }, [actions]);
  useEffect(() => {
    // 打开时取一次菜单；之后只在被拒（售罄等）时重取。
    let live = true;
    actions
      .menu()
      .then((next) => live && setMenu(next))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [actions]);

  const dishes = useMemo(() => new Map((menu ?? []).flatMap((c) => c.items.map((d) => [d.id, d] as const))), [menu]);
  const shown = useMemo(() => {
    const found = visibleMenu(menu ?? [], query, NO_FILTERS, locale, (d) => d.soldOut);
    return query.trim() || category === null ? found : found.filter((c) => c.id === category);
  }, [menu, query, category, locale]);

  const count = picks.reduce((n, p) => n + p.quantity, 0);
  // 只是给员工看的小计，下单时服务端按当时的菜单算。
  const unitPrice = (p: Pick) => {
    const d = dishes.get(p.itemId);
    const picked = d && checkSelection(d.optionGroups, p.options);
    return d && picked?.ok ? d.priceCents + picked.deltaCents : 0;
  };
  const subtotal = picks.reduce((n, p) => n + unitPrice(p) * p.quantity, 0);
  const qtyOf = (itemId: number) => picks.filter((p) => p.itemId === itemId).reduce((n, p) => n + p.quantity, 0);

  const add = (itemId: number, options: Record<string, string[]>, quantity: number, note: string) =>
    change((list) => {
      // 同一道菜、同样的选项和备注并成一行。
      const same = list.find((p) => p.itemId === itemId && (p.note ?? "") === note.trim() && JSON.stringify(p.options) === JSON.stringify(options) && p.quantity + quantity <= 20);
      if (same) return list.map((p) => (p === same ? { ...p, quantity: p.quantity + quantity } : p));
      return [...list, { id: newKey(), itemId, name: dishes.get(itemId)?.name, options, quantity, note: note.trim() || undefined }];
    });
  const choose = (d: GuestDish) => {
    if (d.optionGroups.length === 0) return add(d.id, {}, 1, "");
    setDishId(d.id);
    setDishOpen(true);
  };
  const setPick = (id: string, patch: Partial<Pick>) => change((list) => list.flatMap((p) => (p.id !== id ? [p] : patch.quantity === 0 ? [] : [{ ...p, ...patch }])));

  const locked = !!draft.locked;
  /** 马上记下，不等 effect：面板可能在发送途中关掉或整页刷新，再打开要看到同一个状态。 */
  const keep = (next: Draft) => {
    writeDraft(sessionId, next);
    setDraft(next);
  };

  // 出错提示放顶部：宽屏默认在左下角，平板横屏上会盖住这个面板的「返回」。
  const fail = (message: string) => toast.error(message, { position: "top-center" });

  const send = async () => {
    setSending(true);
    setExpired(false);
    keep({ ...draft, locked: true });
    const body = { sessionId, idempotencyKey: draft.key, items: picks.map(({ itemId, options, quantity, note }) => ({ itemId, options, quantity, note })) };
    let r: StaffOrderResult;
    try {
      r = await retrying(() => postJson<StaffOrderResult>(submitUrl, body));
    } catch (e) {
      // 登录过期和轮询那套一样提示。草稿继续锁着，重新登录回来原样重发。
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403) {
        if (mounted.current) setExpired(true);
        return;
      }
      return void fail(t("errors.network"));
    } finally {
      if (mounted.current) setSending(false);
    }
    // 有明确结果了。下成了，或这一拨客人已经走了：草稿清掉；面板在途中已关掉就不再调 onSent 抢走别的面板。
    settleStaffOrder(sessionId, draft, r, mounted.current, {
      setDraft,
      onSent,
      onToastSent: () => toast.success(t("sent", { code: tableCode, count })),
      onUnavailable: (bad) => {
        const why = new Map(bad.map((b) => [picks[b.index]?.id, b.why]));
        change((list) => list.map((p) => ({ ...p, why: why.get(p.id) })));
        setShowPicks(true);
        void loadMenu();
      },
      onToastFail: (reason) => fail(t(`errors.${reason}`)),
      nextKey: newKey,
    });
  };

  const dish = dishId === null ? null : (dishes.get(dishId) ?? null);
  const blocked = picks.some((p) => p.why);

  return (
    <>
      <SheetHeader className="pr-14 pb-2">
        <SheetTitle>{t("title", { code: tableCode })}</SheetTitle>
        <SheetDescription>{t("description")}</SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col border-t sm:flex-row">
        <div className={cn("min-h-0 min-w-0 flex-1 flex-col", showPicks ? "hidden sm:flex" : "flex")}>
          <div className="space-y-2 px-4 pt-3 pb-2">
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("search")} placeholder={t("search")} className="h-11 pl-9 text-base md:text-sm" />
            </div>
            {!query.trim() && menu && menu.length > 1 && (
              <div role="group" aria-label={tg("categories")} className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {[{ id: null, label: t("all") }, ...menu.map((c) => ({ id: c.id as number | null, label: localize(c.name, locale) }))].map((c) => (
                  <button
                    key={c.id ?? "all"}
                    type="button"
                    aria-pressed={category === c.id}
                    onClick={() => setCategory(c.id)}
                    className={cn(
                      "h-11 min-w-11 shrink-0 rounded-lg border px-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                      category === c.id ? "border-primary/40 bg-brand-soft text-brand" : "bg-card text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-4">
            {failed && (
              <div role="alert" className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p>{t("loadFailed")}</p>
                <Button type="button" variant="outline" className="h-11" onClick={() => void loadMenu()}>
                  <RefreshCw aria-hidden />
                  {t("retry")}
                </Button>
              </div>
            )}
            {!menu && !failed && (
              <div aria-busy className="grid gap-2 md:grid-cols-2">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            )}
            {menu && shown.length === 0 && <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t(menu.length === 0 ? "menuEmpty" : "noMatch")}</p>}
            {shown.map((c) => (
              <section key={c.id} aria-labelledby={`pick-cat-${c.id}`} className="space-y-2">
                <h3 id={`pick-cat-${c.id}`} className="text-xs font-medium text-muted-foreground">
                  {localize(c.name, locale)}
                </h3>
                <ul className="grid gap-2 md:grid-cols-2">
                  {c.items.map((d) => {
                    const n = qtyOf(d.id);
                    return (
                      <li key={d.id}>
                        <button
                          type="button"
                          disabled={d.soldOut || locked}
                          onClick={() => choose(d)}
                          className={cn(
                            "flex h-full min-h-16 w-full items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left shadow-xs outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 enabled:hover:border-primary/40 enabled:active:bg-brand-soft disabled:bg-muted/60 disabled:text-muted-foreground",
                            n > 0 && "border-primary/45 ring-1 ring-primary/15",
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm leading-snug font-medium break-words">{localize(d.name, locale)}</span>{" "}
                            <span className="block text-xs text-muted-foreground tabular-nums">
                              {d.optionGroups.length > 0 ? tg("priceFrom", { price: money(d.priceCents) }) : money(d.priceCents)}
                              {d.soldOut && ` · ${tg("soldOut")}`}
                            </span>
                          </span>{" "}
                          {n > 0 ? (
                            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground tabular-nums">{n}</span>
                          ) : (
                            !d.soldOut && <Plus aria-hidden className="size-4 shrink-0 text-primary" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>

        <section aria-label={t("thisOrder")} className={cn("min-h-0 flex-col bg-muted/30 sm:flex sm:w-72 sm:shrink-0 sm:border-l", showPicks ? "flex flex-1 sm:flex-none" : "hidden")}>
          <h3 className="flex items-baseline justify-between gap-2 px-4 pt-3 pb-2 text-sm font-semibold">
            {t("thisOrder")}
            <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("count", { count })}</span>
          </h3>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-4 pb-3">
            {picks.length === 0 ? (
              <p className="rounded-2xl border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">{t("none")}</p>
            ) : (
              <ul className="space-y-2">
                {picks.map((p) => (
                  <PickRow key={p.id} pick={p} locked={locked} dish={dishes.get(p.itemId)} price={unitPrice(p) * p.quantity} onChange={(patch) => setPick(p.id, patch)} />
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <SheetFooter className="gap-2 border-t pb-[max(1rem,env(safe-area-inset-bottom))]">
        {expired && <SessionExpired className="static" />}
        {locked && !sending && (
          <p role="status" className="text-sm font-medium text-status-dining-foreground">
            {t("locked")}
          </p>
        )}
        {blocked && (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-destructive">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            {t("fixBlocked")}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="h-12" onClick={onBack}>
            {t("back")}
          </Button>
          <Button type="button" variant="outline" className="h-12 sm:hidden" aria-pressed={showPicks} onClick={() => setShowPicks((v) => !v)}>
            {showPicks ? t("keepPicking") : t("review", { count })}
          </Button>
          <Button type="button" className="h-12 min-w-0 flex-1" disabled={count === 0 || blocked || sending} onClick={() => void send()}>
            <Send aria-hidden />
            {sending ? tg("sending") : tg("send")}
            {count > 0 && <span className="tabular-nums max-sm:sr-only">· {money(subtotal)}</span>}
          </Button>
        </div>
      </SheetFooter>

      <DishSheet
        dish={dish}
        soldOut={dish?.soldOut ?? false}
        open={dishOpen && dish !== null}
        onOpenChange={setDishOpen}
        addLabel={t("addToOrder")}
        onAdd={(d, selection, quantity, note) => {
          add(d.id, selection, quantity, note);
          setDishOpen(false);
        }}
      />
    </>
  );
}

function PickRow({ pick, locked, dish, price, onChange }: { pick: Pick; locked: boolean; dish: GuestDish | undefined; price: number; onChange: (patch: Partial<Pick>) => void }) {
  const t = useTranslations("StaffOrder");
  const tg = useTranslations("Guest");
  const locale = useLocale();
  const money = useMoney();
  const [noting, setNoting] = useState(false);
  const known = dish?.name ?? pick.name;
  const name = known ? localize(known, locale) : t("gone");
  const options = dish?.optionGroups.flatMap((g) => (pick.options[g.id] ?? []).map((id) => g.options.find((o) => o.id === id)).flatMap((o) => (o ? [localize(o.name, locale)] : []))) ?? [];
  return (
    <li className={cn("space-y-1.5 rounded-lg border bg-card p-2.5", pick.why && "border-destructive/50 bg-destructive/5")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium break-words">{name}</p>
          {options.length > 0 && <p className="text-xs text-muted-foreground">{options.join(" · ")}</p>}
          {pick.note && !noting && <p className="text-xs break-words text-muted-foreground">{tg("noteLine", { note: pick.note })}</p>}
          {pick.why && <p className="text-xs font-medium text-destructive">{tg(`problem.${pick.why}`)}</p>}
        </div>
        <span className="shrink-0 text-sm tabular-nums">{money(price)}</span>
      </div>
      {noting && <Input autoFocus disabled={locked} aria-label={t("noteFor", { name })} placeholder={tg("notePlaceholder")} value={pick.note ?? ""} maxLength={NOTE_MAX} onChange={(e) => onChange({ note: e.target.value || undefined })} onKeyDown={(e) => e.key === "Enter" && setNoting(false)} className="h-11 text-base md:text-sm" />}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="icon" className="size-11" disabled={locked} aria-label={t("noteFor", { name })} aria-pressed={noting} onClick={() => setNoting((v) => !v)}>
          <MessageSquarePlus aria-hidden />
        </Button>
        <div role="group" aria-label={name} className="flex items-center rounded-lg border bg-background">
          <Button type="button" variant="ghost" size="icon" className="size-11" disabled={locked} aria-label={pick.quantity === 1 ? tg("removeLine", { name }) : tg("fewer", { name })} onClick={() => onChange({ quantity: pick.quantity - 1 })}>
            {pick.quantity === 1 ? <X aria-hidden className="text-destructive" /> : <Minus aria-hidden />}
          </Button>
          <span aria-live="polite" className="min-w-7 text-center text-sm font-semibold tabular-nums">
            {pick.quantity}
          </span>
          <Button type="button" variant="ghost" size="icon" className="size-11" aria-label={tg("more", { name })} disabled={locked || pick.quantity >= 20} onClick={() => onChange({ quantity: pick.quantity + 1 })}>
            <Plus aria-hidden />
          </Button>
        </div>
      </div>
    </li>
  );
}
