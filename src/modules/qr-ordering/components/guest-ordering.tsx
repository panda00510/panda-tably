"use client";

import { BellRing, ChevronUp, ReceiptText, Search, ShoppingBasket, SlidersHorizontal, WifiOff, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useBackClose } from "@/components/use-back-close";
import { localize } from "@/i18n/localized-text";
import { POLL_MS, POLL_TIMEOUT_MS } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { menuShape, type GuestCategory, type GuestDish, type GuestRequest, type GuestState } from "../guest-types";
import { CartSheet, type SheetTab } from "./cart-sheet";
import { DishCard } from "./dish-card";
import { DishSheet } from "./dish-sheet";
import { FilterSheet } from "./filter-sheet";
import { GuestStore, type GuestActions, type PollResult } from "./guest-store";
import { askStaff, filterCount, NO_FILTERS, visibleMenu, type MenuFilters } from "./menu-filter";
import { newKey } from "./new-key";
import { ServiceSheet } from "./service-sheet";
import { useMoney } from "./use-money";
import { GuestSkeleton } from "./guest-skeleton";
import { NewVisit, rememberVisit, useRememberedVisit, VisitEnded } from "./visit-ended";

export async function fetchState(token: string, sessionKey: string): Promise<PollResult> {
  // 超时抛错，GuestStore 按一次失败算；不设上限的话挂起的请求会让轮询一直停着。
  const res = await fetch(`/api/t/${encodeURIComponent(token)}/state?s=${encodeURIComponent(sessionKey)}`, { cache: "no-store", signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });
  if (res.status === 404 || res.status === 410) return { status: "closed" };
  if (res.status === 429) return { status: "limited" };
  if (!res.ok) return { status: "error" };
  return { status: "ok", state: ((await res.json()) as { state: GuestState }).state };
}

type Props = {
  token: string;
  /** 这一拨客人的会话凭据：轮询带上它，换了一拨客人后这个页面就结束。 */
  sessionKey: string;
  branchName: string;
  tableCode: string;
  menu: GuestCategory[];
  initial: GuestState;
  actions: GuestActions;
};

/**
 * 进点单页之前先看这台手机记得的是哪一次用餐：没记过或就是这一次，直接进；是上一拨的，先确认（D46）。
 * 读到本机记录之前只放骨架，新客人的购物车和已点不会先闪出来。进去之后不再重判。
 */
export function GuestOrdering(props: Props) {
  const { token, sessionKey } = props;
  const visit = useRememberedVisit(token);
  const [entered, setEntered] = useState(false);
  if (!entered && (visit === null || visit === sessionKey)) setEntered(true);
  if (entered) return <Ordering {...props} />;
  if (visit === undefined) return <GuestSkeleton />;
  return (
    <NewVisit
      onEnter={() => {
        rememberVisit(token, sessionKey);
        setEntered(true);
      }}
    />
  );
}

/**
 * 食客扫码点单（免登录）：窄页头（门店、桌号、叫服务员）→ 吸顶的搜索 / 筛选 / 分类 → 菜单 → 底部悬浮购物车。
 * 菜品详情、购物车与账单、叫服务员、筛选各是一个底部弹层。
 * 状态都在 GuestStore 里（乐观更新、串行提交、轮询同步）；这里只负责展示和把点按转成意图。
 * 菜名等多语言内容整份传过来，在浏览器里按本机语种选字，同桌不同手机可以各用各的语种。
 */
function Ordering({ token, sessionKey, branchName, tableCode, menu, initial, actions }: Props) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const router = useRouter();
  const money = useMoney();
  const [store] = useState(() => new GuestStore({ token, initial, actions, fetchState: () => fetchState(token, sessionKey), newKey }));
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const [cartOpen, setCartOpen] = useState(false);
  const [tab, setTab] = useState<SheetTab>("cart");
  const [dishId, setDishId] = useState<number | null>(null);
  const [dishOpen, setDishOpen] = useState(false);
  const [serviceOpen, setServiceOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filters, setFilters] = useState<MenuFilters>(NO_FILTERS);
  const [query, setQuery] = useState("");

  useEffect(() => rememberVisit(token, sessionKey), [token, sessionKey]);

  // 每 4 秒对一次账；标签页在后台就暂停，切回来马上补一次。
  useEffect(() => {
    const tick = () => document.visibilityState === "visible" && void store.poll();
    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [store]);

  // 上下架或选项改了：让服务端重新渲染菜单。同一份菜单只刷新一次。
  const shape = useMemo(() => menuShape(menu), [menu]);
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (view.menu === shape || refreshedFor.current === view.menu) return;
    refreshedFor.current = view.menu;
    router.refresh();
  }, [view.menu, shape, router]);

  // 提示：同一条只弹一次。
  const shownNotice = useRef(0);
  useEffect(() => {
    const n = view.notice;
    if (!n || n.id === shownNotice.current) return;
    shownNotice.current = n.id;
    // 请求彻底卡住时，后面的 server action 会排在它后面发不出去，只有刷新能恢复（购物车在服务端，刷新不丢）。
    toast.error(t(`notice.${n.kind}`, { seconds: n.seconds ?? 5, max: 50 }), n.kind === "network" ? { duration: 10_000, action: { label: t("reload"), onClick: () => location.reload() } } : undefined);
  }, [view.notice, t]);

  // 服务员处理完了：给个回音（不管弹层开没开）。
  const lastRequests = useRef<GuestRequest[]>(initial.requests);
  useEffect(() => {
    for (const r of view.requests)
      if (r.status === "done" && lastRequests.current.some((x) => x.kind === r.kind && x.status === "waiting"))
        toast.success(t("service.handled", { what: t(`service.kind.${r.kind}`) }));
    lastRequests.current = view.requests;
  }, [view.requests, t]);

  // 售罄和价格以最新一次同步为准（弹层开着时改价、售罄也马上反映）。
  const live = useMemo(
    () => menu.map((c) => ({ ...c, items: c.items.map((d) => ({ ...d, soldOut: view.soldOut[d.id] ?? d.soldOut, priceCents: view.price[d.id] ?? d.priceCents })) })),
    [menu, view.soldOut, view.price],
  );
  const shown = useMemo(() => visibleMenu(live, query, filters, locale, (d) => d.soldOut), [live, query, filters, locale]);
  const total = live.reduce((n, c) => n + c.items.length, 0);
  const left = shown.reduce((n, c) => n + c.items.length, 0);
  const narrowed = filterCount(filters) > 0;
  const dish = live.flatMap((c) => c.items).find((d) => d.id === dishId) ?? null;

  const onCartOpenChange = (open: boolean) => {
    setCartOpen(open);
    if (!open) store.resetSubmit(); // 关掉弹层 = 看过了结果（已发送 / 过期提示）
  };
  // 手机返回键关掉最上面的弹层，不离开点单页。这一餐结束时弹层跟着没了，那条历史记录也退掉。
  useBackClose(!view.closed && (cartOpen || (dishOpen && dish !== null) || serviceOpen || filterOpen), () => {
    if (cartOpen) onCartOpenChange(false);
    setDishOpen(false);
    setServiceOpen(false);
    setFilterOpen(false);
  });

  if (view.closed) return <VisitEnded token={token} sessionKey={sessionKey} />;

  const openCart = (to: SheetTab) => {
    setTab(to);
    setCartOpen(true);
  };
  const openDish = (d: GuestDish) => {
    setDishId(d.id);
    setDishOpen(true);
  };
  const hint = (d: GuestDish) => {
    const ask = askStaff(d, filters);
    return [ask.allergens && t("filters.askAllergens"), ask.spice && t("filters.askSpice")].filter(Boolean).join(" · ") || undefined;
  };
  const hasOrders = view.orders.length > 0;
  const showBar = view.lines.length > 0 || hasOrders;
  const waiting = view.requests.filter((r) => r.status === "waiting").length;

  return (
    <div className={cn("pb-6", showBar && "pb-28")}>
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 pt-3 pb-1">
        <div className="min-w-0">
          <h1 className="font-display text-lg leading-snug font-semibold tracking-tight [overflow-wrap:anywhere]">{branchName}</h1>
          <p className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{t("table", { code: tableCode })}</span> · {t("sharedCart")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setServiceOpen(true)}
          className={cn(
            "flex h-11 shrink-0 items-center gap-2 rounded-xl border px-4 text-sm font-medium shadow-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            waiting > 0 ? "border-primary bg-brand-soft text-brand" : "bg-card hover:bg-muted",
          )}
        >
          <BellRing aria-hidden className="size-4" />
          {waiting > 0 ? t("service.waiting") : t("service.open")}
        </button>
      </div>

      {view.offline && (
        <div className="mx-auto max-w-4xl px-4 py-2">
          <div role="status" className="flex items-center gap-2 rounded-2xl border border-status-dining/40 bg-status-dining-soft px-3 py-2 text-sm text-status-dining-foreground">
            <WifiOff aria-hidden className="size-4 shrink-0" />
            {t("offline")}
          </div>
        </div>
      )}

      {menu.length > 0 && (
        <div className="sticky top-14 z-10 border-b bg-background/95 backdrop-blur">
          <div className="mx-auto flex max-w-4xl gap-2 px-4 pt-2 pb-2">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("searchPlaceholder")}
                aria-label={t("searchPlaceholder")}
                className="h-11 w-full rounded-xl border border-border/80 bg-card pr-11 pl-10 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button type="button" aria-label={t("searchClear")} onClick={() => setQuery("")} className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground">
                  <X aria-hidden className="size-4" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setFilterOpen(true)}
              className={cn(
                "flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full border px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                narrowed ? "border-primary bg-brand-soft text-brand" : "bg-card hover:bg-muted",
              )}
            >
              <SlidersHorizontal aria-hidden className="size-4" />
              {t("filters.open")}
              {narrowed && <span className="tabular-nums">{filterCount(filters)}</span>}
            </button>
          </div>
          {narrowed && (
            <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 pb-1">
              <p role="status" className="text-sm text-muted-foreground">
                {t("filters.left", { count: left, total })}
              </p>
              <button type="button" onClick={() => setFilters(NO_FILTERS)} className="flex h-11 shrink-0 items-center gap-1 rounded-full px-3 text-sm font-semibold text-brand outline-none hover:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50">
                <X aria-hidden className="size-4" />
                {t("filters.clear")}
              </button>
            </div>
          )}
          {!query.trim() && <CategoryTabs menu={shown} />}
        </div>
      )}

      <div className="mx-auto max-w-4xl space-y-7 px-4 pt-4">
        {menu.length === 0 ? (
          <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
            <h2 className="text-base font-semibold">{t("menuEmpty.title")}</h2>
            <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">{t("menuEmpty.body")}</p>
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-2xl border border-dashed bg-card px-6 py-12 text-center">
            <Search aria-hidden className="mx-auto size-7 text-muted-foreground/60" />
            <p className="mt-3 text-sm font-medium text-muted-foreground">{query.trim() ? t("searchNoMatch", { query: query.trim() }) : t("filters.none")}</p>
            {narrowed && (
              <button type="button" onClick={() => setFilters(NO_FILTERS)} className="mt-3 h-11 rounded-full border bg-card px-5 text-sm font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
                {t("filters.clear")}
              </button>
            )}
          </div>
        ) : (
          shown.map((c) => (
            <section key={c.id} id={`cat-${c.id}`} aria-labelledby={`cat-title-${c.id}`} className="scroll-mt-44">
              <h2 id={`cat-title-${c.id}`} className="mb-3 text-lg font-semibold tracking-tight">
                {localize(c.name, locale)}
              </h2>
              <ul className="grid gap-3 md:grid-cols-2">
                {c.items.map((d) => (
                  <DishCard
                    key={d.id}
                    dish={d}
                    soldOut={d.soldOut}
                    quantity={view.qtyByItem[d.id] ?? 0}
                    hint={hint(d)}
                    onBump={(x, delta) => store.bumpSimple(x, delta)}
                    onOpen={openDish}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <DishSheet
        dish={dish}
        soldOut={dish?.soldOut ?? false}
        open={dishOpen && dish !== null}
        onOpenChange={setDishOpen}
        onAdd={(d, selection, quantity, note) => {
          store.add(d, selection, quantity, note);
          setDishOpen(false);
        }}
      />
      <FilterSheet open={filterOpen} onOpenChange={setFilterOpen} filters={filters} onChange={setFilters} left={left} />
      <ServiceSheet open={serviceOpen} onOpenChange={setServiceOpen} requests={view.requests} owes={view.orders.some((o) => o.subtotalCents > 0)} onAsk={(kind, on) => store.service(kind, on)} />
      <CartSheet token={token} open={cartOpen} onOpenChange={onCartOpenChange} tab={tab} onTab={setTab} tableCode={tableCode} view={view} store={store} />

      {showBar && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto flex max-w-4xl gap-2">
            {view.lines.length > 0 ? (
              <>
                {hasOrders && (
                  <button
                    type="button"
                    aria-label={t("viewOrdered")}
                    onClick={() => openCart("ordered")}
                    className="pointer-events-auto flex size-14 shrink-0 items-center justify-center rounded-2xl border bg-card text-brand shadow-float outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <ReceiptText aria-hidden className="size-5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openCart("cart")}
                  className="pointer-events-auto flex h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl bg-primary px-4 text-primary-foreground shadow-float ring-1 ring-primary-foreground/15 outline-none transition-transform animate-in slide-in-from-bottom-4 fade-in focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.985] motion-reduce:animate-none motion-reduce:transition-none"
                >
                  <span className="relative flex size-9 items-center justify-center rounded-full bg-primary-foreground/15">
                    <ShoppingBasket aria-hidden className="size-5" />
                    {view.count > 0 && (
                      <span
                        key={view.count}
                        aria-hidden
                        className="absolute -top-1 -right-1 flex min-w-5 items-center justify-center rounded-full bg-primary-foreground px-1 text-xs font-bold text-primary tabular-nums animate-pop-bump motion-reduce:animate-none"
                      >
                        {view.count}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1 text-left text-base font-semibold">
                    {t("viewCart")}
                    <span className="sr-only"> ({t("itemCount", { count: view.count })})</span>
                    {view.problemCount > 0 && <span className="ml-2 rounded-md bg-primary-foreground/20 px-1.5 py-0.5 text-xs font-medium">{t("needsAttention")}</span>}
                  </span>
                  <span className="text-base font-semibold tabular-nums">{money(view.subtotalCents)}</span>
                  <ChevronUp aria-hidden className="size-5 opacity-70" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => openCart("ordered")}
                className="pointer-events-auto flex h-14 w-full items-center gap-3 rounded-2xl border bg-card px-4 shadow-float outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.99] motion-reduce:active:scale-100"
              >
                <ReceiptText aria-hidden className="size-5 text-brand" />
                <span className="flex-1 text-left text-base font-semibold">{t("viewOrdered")}</span>
                <span className="text-sm text-muted-foreground">{t("ordersCount", { count: view.orders.length })}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 分类标签（在吸顶区里）：点击滚到对应分类，滚动时高亮当前所在分类，并把高亮的标签带进可视范围。 */
function CategoryTabs({ menu }: { menu: GuestCategory[] }) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const [scrolled, setActive] = useState<number | null>(null);
  const active = menu.some((c) => c.id === scrolled) ? scrolled : (menu[0]?.id ?? null);
  const barRef = useRef<HTMLDivElement>(null);
  const clickedAt = useRef(0);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Date.now() - clickedAt.current < 700) return; // 点击后的平滑滚动期间不跟着乱跳
      const line = (barRef.current?.getBoundingClientRect().bottom ?? 0) + 32;
      let current = menu[0]?.id ?? null;
      for (const c of menu) {
        const el = document.getElementById(`cat-${c.id}`);
        if (el && el.getBoundingClientRect().top <= line) current = c.id;
      }
      // 滚到底了：最后一个分类可能永远到不了吸顶线，直接高亮它。
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = menu.at(-1)?.id ?? current;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [menu]);

  const smooth = () => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  useEffect(() => {
    const bar = barRef.current;
    const el = bar?.querySelector<HTMLElement>(`[data-cat="${active}"]`);
    if (el && bar) bar.scrollTo({ left: el.offsetLeft - bar.clientWidth / 2 + el.clientWidth / 2, behavior: smooth() });
  }, [active]);

  if (menu.length < 2) return null;
  return (
    <nav aria-label={t("categories")}>
      <div ref={barRef} className="relative mx-auto flex max-w-4xl gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {menu.map((c) => (
          <button
            key={c.id}
            type="button"
            data-cat={c.id}
            aria-current={active === c.id ? "true" : undefined}
            onClick={() => {
              clickedAt.current = Date.now();
              setActive(c.id);
              document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: smooth(), block: "start" });
            }}
            className={cn(
              "h-11 min-w-11 shrink-0 rounded-full border px-4 text-sm font-medium outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
              active === c.id ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {localize(c.name, locale)}
          </button>
        ))}
      </div>
    </nav>
  );
}
