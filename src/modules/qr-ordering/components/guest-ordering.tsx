"use client";

import { ChevronUp, ReceiptText, Search, ShoppingBasket, WifiOff, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import type { GuestCategory, GuestDish, GuestState } from "../guest-types";
import { CartSheet, type SheetTab } from "./cart-sheet";
import { DishCard } from "./dish-card";
import { GuestStore, type GuestActions, type PollResult } from "./guest-store";
import { NotSeated } from "./not-seated";
import { OptionSheet } from "./option-sheet";
import { useMoney } from "./use-money";

const POLL_MS = 4000;

// 幂等键 / clientKey：crypto.getRandomValues 在局域网 http 调试页也能用（randomUUID 不行）。
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

async function fetchState(token: string): Promise<PollResult> {
  const res = await fetch(`/api/t/${encodeURIComponent(token)}/state`, { cache: "no-store" });
  if (res.status === 404 || res.status === 410) return { status: "closed" };
  if (res.status === 429) return { status: "limited" };
  if (!res.ok) return { status: "error" };
  return { status: "ok", state: ((await res.json()) as { state: GuestState }).state };
}

/**
 * 食客扫码点单（免登录）：分类吸顶 → 菜品卡片 → 选项弹层 → 底部悬浮购物车 → 购物车 / 已点弹层。
 * 状态都在 GuestStore 里（乐观更新、串行提交、轮询同步）；这里只负责展示和把点按转成意图。
 * 菜名等多语言内容整份传过来，在浏览器里按本机语种选字，同桌不同手机可以各用各的语种。
 */
export function GuestOrdering({
  token,
  branchName,
  tableCode,
  menu,
  initial,
  actions,
}: {
  token: string;
  branchName: string;
  tableCode: string;
  menu: GuestCategory[];
  initial: GuestState;
  actions: GuestActions;
}) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const router = useRouter();
  const money = useMoney();
  const [store] = useState(() => new GuestStore({ token, initial, actions, fetchState: () => fetchState(token), newKey }));
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const [cartOpen, setCartOpen] = useState(false);
  const [tab, setTab] = useState<SheetTab>("cart");
  const [optionDish, setOptionDish] = useState<GuestDish | null>(null);
  const [optionOpen, setOptionOpen] = useState(false);
  const [query, setQuery] = useState("");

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

  // 菜品集合变了（总部 / 分店上下架）：让服务端重新渲染菜单。同一组 id 只刷新一次。
  const menuIds = useMemo(() => menu.flatMap((c) => c.items.map((i) => i.id)).sort((a, b) => a - b).join(","), [menu]);
  const liveIds = Object.keys(view.soldOut).map(Number).sort((a, b) => a - b).join(",");
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (liveIds === menuIds || refreshedFor.current === liveIds) return;
    refreshedFor.current = liveIds;
    router.refresh();
  }, [liveIds, menuIds, router]);

  // 提示：同一条只弹一次。
  const shownNotice = useRef(0);
  useEffect(() => {
    const n = view.notice;
    if (!n || n.id === shownNotice.current) return;
    shownNotice.current = n.id;
    toast.error(t(`notice.${n.kind}`, { seconds: n.seconds ?? 5, max: 50 }));
  }, [view.notice, t]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleMenu = useMemo(() => {
    if (!normalizedQuery) return menu;
    return menu
      .map((c) => ({
        ...c,
        items: c.items.filter((d) => {
          const name = localize(d.name, locale).toLowerCase();
          const desc = localize(d.description, locale).toLowerCase();
          return name.includes(normalizedQuery) || desc.includes(normalizedQuery);
        }),
      }))
      .filter((c) => c.items.length > 0);
  }, [menu, normalizedQuery, locale]);

  if (view.closed) return <NotSeated variant="closed" />;

  const openCart = (to: SheetTab) => {
    setTab(to);
    setCartOpen(true);
  };
  const onCartOpenChange = (open: boolean) => {
    setCartOpen(open);
    if (!open) store.resetSubmit(); // 关掉弹层 = 看过了结果（已发送 / 过期提示）
  };
  const pickOptions = (dish: GuestDish) => {
    setOptionDish(dish);
    setOptionOpen(true);
  };
  const hasOrders = view.orders.length > 0;
  const showBar = view.lines.length > 0 || hasOrders;

  return (
    <div className={cn("pb-6", showBar && "pb-28")}>
      <div className="mx-auto max-w-4xl px-4 pt-4 pb-3 sm:pt-6">
        <div className="relative overflow-hidden rounded-3xl bg-brand-banner p-5 text-primary-foreground shadow-lg sm:p-7">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid-inverse opacity-45" />
          <div className="relative flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex shrink-0 items-center rounded-full bg-primary-foreground px-3 py-1 text-xs font-semibold whitespace-nowrap text-primary shadow-xs">
              {t("table", { code: tableCode })}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-foreground/15 px-2.5 py-1 text-xs font-medium backdrop-blur-xs">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary-foreground opacity-75 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2 rounded-full bg-primary-foreground" />
              </span>
              {t("liveSync")}
            </span>
          </div>
          <h1 className="relative mt-4 font-display text-2xl font-semibold tracking-tight text-balance sm:text-4xl">{branchName}</h1>
          <p className="relative mt-1.5 text-sm opacity-90">{t("tagline")}</p>
        </div>

        {menu.length > 0 && (
          <div className="relative z-10 mx-2 -mt-5 sm:mx-4">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className="h-12 w-full rounded-full border border-border/80 bg-card pr-11 pl-11 text-base text-foreground shadow-md outline-none transition-all placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            {query && (
              <button
                type="button"
                aria-label={t("searchClear")}
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X aria-hidden className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>

      {view.offline && (
        <div className="mx-auto max-w-4xl px-4 pb-3">
          <div role="status" className="flex items-center gap-2 rounded-xl border border-status-dining/40 bg-status-dining-soft px-3 py-2 text-sm text-status-dining-foreground">
            <WifiOff aria-hidden className="size-4 shrink-0" />
            {t("offline")}
          </div>
        </div>
      )}

      {!normalizedQuery && <CategoryTabs menu={menu} />}

      <div className="mx-auto max-w-4xl space-y-8 px-4 pt-5">
        {menu.length === 0 ? (
          <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
            <h2 className="text-base font-semibold">{t("menuEmpty.title")}</h2>
            <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">{t("menuEmpty.body")}</p>
          </div>
        ) : visibleMenu.length === 0 ? (
          <div className="rounded-2xl border border-dashed bg-card px-6 py-12 text-center">
            <Search aria-hidden className="mx-auto size-7 text-muted-foreground/60" />
            <p className="mt-3 text-sm font-medium text-muted-foreground">{t("searchNoMatch", { query: query.trim() })}</p>
          </div>
        ) : (
          visibleMenu.map((c) => (
            <section key={c.id} id={`cat-${c.id}`} aria-labelledby={`cat-title-${c.id}`} className="scroll-mt-32">
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <h2 id={`cat-title-${c.id}`} className="text-lg font-semibold tracking-tight">
                  {localize(c.name, locale)}
                </h2>
                <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">{c.items.length}</span>
              </div>
              <ul className="grid gap-3.5 md:grid-cols-2">
                {c.items.map((dish) => (
                  <DishCard
                    key={dish.id}
                    dish={dish}
                    soldOut={view.soldOut[dish.id] ?? dish.soldOut}
                    quantity={view.qtyByItem[dish.id] ?? 0}
                    onBump={(d, delta) => store.bumpSimple(d, delta)}
                    onPickOptions={pickOptions}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <OptionSheet
        dish={optionDish}
        open={optionOpen}
        onOpenChange={setOptionOpen}
        onAdd={(dish, selection, quantity) => {
          store.addWithOptions(dish, selection, quantity);
          setOptionOpen(false);
        }}
      />

      <CartSheet open={cartOpen} onOpenChange={onCartOpenChange} tab={tab} onTab={setTab} tableCode={tableCode} view={view} store={store} />

      {showBar && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-4xl">
            {view.lines.length > 0 ? (
              <button
                type="button"
                onClick={() => openCart("cart")}
                className="pointer-events-auto flex h-14 w-full items-center gap-3 rounded-2xl bg-primary px-4 text-primary-foreground shadow-float ring-1 ring-primary-foreground/15 outline-none transition-all duration-150 animate-in slide-in-from-bottom-4 fade-in hover:brightness-105 focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.985] motion-reduce:animate-none motion-reduce:transition-none"
              >
                <span className="relative flex size-9 items-center justify-center rounded-full bg-primary-foreground/15">
                  <ShoppingBasket aria-hidden className="size-5" />
                  {view.count > 0 && (
                    <span
                      key={view.count}
                      aria-hidden
                      className="absolute -top-1 -right-1 flex min-w-5 items-center justify-center rounded-full bg-primary-foreground px-1 text-xs font-bold text-primary tabular-nums animate-pop-bump"
                    >
                      {view.count}
                    </span>
                  )}
                </span>
                <span className="flex-1 text-left text-base font-semibold">
                  {t("viewCart")}
                  <span className="sr-only"> ({t("itemCount", { count: view.count })})</span>
                  {view.problemCount > 0 && <span className="ml-2 rounded-md bg-primary-foreground/20 px-1.5 py-0.5 text-xs font-medium">{t("needsAttention")}</span>}
                </span>
                <span className="text-base font-semibold tabular-nums">{money(view.subtotalCents)}</span>
                <ChevronUp aria-hidden className="size-5 opacity-70" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openCart("ordered")}
                className="pointer-events-auto flex h-14 w-full items-center gap-3 rounded-2xl border bg-card px-4 shadow-float outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.99]"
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

/** 分类吸顶标签：点击滚到对应分类，滚动时高亮当前所在分类，并把高亮的标签带进可视范围。 */
function CategoryTabs({ menu }: { menu: GuestCategory[] }) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const [active, setActive] = useState<number | null>(menu[0]?.id ?? null);
  const barRef = useRef<HTMLDivElement>(null);
  const clickedAt = useRef(0);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Date.now() - clickedAt.current < 700) return; // 点击后的平滑滚动期间不跟着乱跳
      let current = menu[0]?.id ?? null;
      for (const c of menu) {
        const el = document.getElementById(`cat-${c.id}`);
        if (el && el.getBoundingClientRect().top <= 140) current = c.id;
      }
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

  useEffect(() => {
    const el = barRef.current?.querySelector<HTMLElement>(`[data-cat="${active}"]`);
    if (el && barRef.current) barRef.current.scrollTo({ left: el.offsetLeft - barRef.current.clientWidth / 2 + el.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  if (menu.length < 2) return null;
  return (
    <nav aria-label={t("categories")} className="sticky top-14 z-10 border-b bg-background/90 backdrop-blur">
      <div ref={barRef} className="mx-auto flex max-w-4xl gap-2 overflow-x-auto px-4 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {menu.map((c) => (
          <button
            key={c.id}
            type="button"
            data-cat={c.id}
            aria-current={active === c.id ? "true" : undefined}
            onClick={() => {
              clickedAt.current = Date.now();
              setActive(c.id);
              document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
            }}
            className={cn(
              "h-10 shrink-0 rounded-full border px-4 text-sm font-medium transition-all duration-150 outline-none select-none active:scale-95 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
              active === c.id
                ? "border-primary bg-primary text-primary-foreground shadow-sm"
                : "bg-card text-muted-foreground hover:border-primary/40 hover:bg-brand-soft hover:text-foreground",
            )}
          >
            {localize(c.name, locale)}
          </button>
        ))}
      </div>
    </nav>
  );
}
