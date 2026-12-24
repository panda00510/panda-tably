"use client";

import { Search, UtensilsCrossed } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { localize, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import type { MenuActionResult } from "../form-errors";
import type { DishTags } from "../tags";
import { DishTagList } from "./dish-tags";
import { DishThumb } from "./dish-thumb";

export type BranchMenuRow = {
  id: number;
  name: LocalizedText;
  imageUrl: string | null;
  effectivePriceCents: number;
  hasBranchPrice: boolean;
  enabled: boolean;
  soldOut: boolean;
} & DishTags;
export type BranchMenuSection = { id: number; name: LocalizedText; items: BranchMenuRow[] };
export type BranchMenuActions = {
  setSoldOut: (itemId: number, soldOut: boolean) => Promise<MenuActionResult>;
  setOnMenu: (itemId: number, enabled: boolean) => Promise<MenuActionResult>;
};

type Filter = "all" | "soldOut" | "off";

type Props = {
  sections: BranchMenuSection[];
  /** 分店经理及以上可以上下架；分店员工只能估清。服务端 action 会再查一次。 */
  canEditMenu: boolean;
  actions: BranchMenuActions;
};

/** 分店菜单：估清和上下架开关，点了立刻生效，保存失败自动退回原状态。 */
export function BranchMenuBoard({ sections, canEditMenu, actions }: Props) {
  const t = useTranslations("BranchMenu");
  const locale = useLocale() as Locale;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const all = sections.flatMap((s) => s.items);
  if (all.length === 0) {
    return <EmptyState icon={UtensilsCrossed} title={t("emptyTitle")} description={t("emptyBody")} />;
  }

  const counts = { all: all.length, soldOut: all.filter((i) => i.soldOut).length, off: all.filter((i) => !i.enabled).length };
  // 搜所有语种：店员可能用英文菜名找中文界面里的菜。
  const q = query.trim().toLowerCase();
  const matches = (i: BranchMenuRow) =>
    (filter === "all" || (filter === "soldOut" ? i.soldOut : !i.enabled)) &&
    (!q || Object.values(i.name).some((n) => n?.toLowerCase().includes(q)));
  const visible = sections.map((s) => ({ ...s, items: s.items.filter(matches) })).filter((s) => s.items.length > 0);

  const filters: Filter[] = canEditMenu || counts.off > 0 ? ["all", "soldOut", "off"] : ["all", "soldOut"];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t("filterLabel")} className="inline-flex rounded-xl border bg-muted/60 p-1">
          {filters.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                "inline-flex h-11 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                filter === f ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`filters.${f}`)}
              <span className="text-xs text-muted-foreground tabular-nums">{counts[f]}</span>
            </button>
          ))}
        </div>
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="h-11 rounded-xl bg-card pl-10 shadow-xs"
          />
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="rounded-2xl border border-dashed bg-card/60 px-5 py-10 text-center text-sm text-muted-foreground">
          {filter === "soldOut" && !q ? t("noneSoldOut") : filter === "off" && !q ? t("noneOff") : t("noMatch")}
        </p>
      ) : (
        visible.map((section) => (
          <section key={section.id} aria-labelledby={`bm-${section.id}`} className="overflow-hidden rounded-2xl border bg-card shadow-xs">
            <h2 id={`bm-${section.id}`} className="border-b bg-muted/35 px-4 py-3 text-sm font-semibold tracking-tight sm:px-5">
              {localize(section.name, locale)}
            </h2>
            <ul className="divide-y">
              {section.items.map((item) => (
                <DishRow key={item.id} item={item} locale={locale} canEditMenu={canEditMenu} actions={actions} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function DishRow({
  item,
  locale,
  canEditMenu,
  actions,
}: {
  item: BranchMenuRow;
  locale: Locale;
  canEditMenu: boolean;
  actions: BranchMenuActions;
}) {
  const t = useTranslations("BranchMenu");
  const format = useFormatter();
  const name = localize(item.name, locale);
  const [state, setOptimistic] = useOptimistic(
    { soldOut: item.soldOut, enabled: item.enabled },
    (s, patch: Partial<{ soldOut: boolean; enabled: boolean }>) => ({ ...s, ...patch }),
  );
  // 一次请求没回来前先锁住这行的开关：连点时请求可能乱序到达，最后存下的就不是界面上显示的状态。
  const [pending, startTransition] = useTransition();

  const change = (patch: Partial<{ soldOut: boolean; enabled: boolean }>, save: () => Promise<MenuActionResult>) =>
    startTransition(async () => {
      setOptimistic(patch);
      // 断网或服务器出错时 action 会直接抛错；接住它，开关自动退回原状态，不让整页跳到出错页。
      const result = await save().catch(() => null);
      if (!result?.ok) toast.error(t("failed", { dish: name }));
    });

  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 sm:px-5" aria-busy={pending || undefined}>
      <div className="flex min-w-0 flex-1 basis-56 items-center gap-3 py-1">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className={cn("text-sm font-medium [overflow-wrap:anywhere]", !state.enabled && "text-muted-foreground")}>{name}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <span className="tabular-nums">
              {format.number(item.effectivePriceCents / 100, "price")}
            </span>
            {item.hasBranchPrice && <span>{t("branchPrice")}</span>}
          </p>
          <DishTagList dish={item} />
        </div>
        <DishThumb src={item.imageUrl} className={cn(!state.enabled && "opacity-50")} />
      </div>
      <div className="ml-auto flex items-center gap-5">
        <label className="flex items-center gap-2 text-sm">
          <span className={cn(state.soldOut ? "font-medium text-status-dining-foreground" : "text-muted-foreground")}>
            {t("soldOut")}
          </span>
          <Switch
            checked={state.soldOut}
            tone="warning"
            disabled={pending}
            aria-label={t("soldOutLabel", { dish: name })}
            onCheckedChange={(soldOut) => change({ soldOut }, () => actions.setSoldOut(item.id, soldOut))}
          />
        </label>
        {canEditMenu ? (
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t("onMenu")}</span>
            <Switch
              checked={state.enabled}
              disabled={pending}
              aria-label={t("onMenuLabel", { dish: name })}
              onCheckedChange={(enabled) => change({ enabled }, () => actions.setOnMenu(item.id, enabled))}
            />
          </label>
        ) : (
          !state.enabled && (
            <span className="inline-flex h-6 items-center rounded-full bg-muted px-2.5 text-xs font-medium text-muted-foreground">
              {t("offMenu")}
            </span>
          )
        )}
      </div>
    </li>
  );
}
