"use client";

import { ArrowDown, ArrowUp, Ellipsis, FolderPlus, Pencil, Plus, Trash2, UtensilsCrossed } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link } from "@/i18n/navigation";
import { localize, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import type { MenuActionResult } from "../form-errors";
import type { DishTags } from "../tags";
import { CategoryNameForm } from "./category-name-form";
import { DishTagList } from "./dish-tags";
import { DishThumb } from "./dish-thumb";
import { MissingTranslations } from "./missing-translations";

export type BoardItem = {
  id: number;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number;
  imageUrl: string | null;
  isActive: boolean;
  optionGroupCount: number;
  missing: string[];
  /** 有启用语种没写描述。 */
  lacksDescription: boolean;
} & DishTags;
export type BoardCategory = { id: number; name: LocalizedText; missing: string[]; items: BoardItem[] };

export type MenuBoardActions = {
  createCategory: (name: LocalizedText) => Promise<MenuActionResult>;
  renameCategory: (id: number, name: LocalizedText) => Promise<MenuActionResult>;
  deleteCategory: (id: number) => Promise<MenuActionResult>;
  reorderCategories: (ids: number[]) => Promise<MenuActionResult>;
  reorderItems: (categoryId: number, ids: number[]) => Promise<MenuActionResult>;
};

/** 查漏补缺用的筛选，不是告警。归档的菜不算。 */
const FILTERS = ["all", "noPhoto", "noDescription"] as const;
type Filter = (typeof FILTERS)[number];
const matches: Record<Filter, (i: BoardItem) => boolean> = {
  all: () => true,
  noPhoto: (i) => i.isActive && !i.imageUrl,
  noDescription: (i) => i.isActive && i.lacksDescription,
};

type Props = { categories: BoardCategory[]; locales: Locale[]; actions: MenuBoardActions };

const moved = <T,>(list: T[], from: number, delta: number) => {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(from + delta, 0, x!);
  return next;
};

/** 总部菜单库：分类（新建、改名、删除、排序）和每个分类下的菜品（排序、进入编辑）。 */
export function MenuBoard({ categories, locales, actions }: Props) {
  const t = useTranslations("HqMenu");
  const locale = useLocale() as Locale;
  // 排序先在界面上生效，服务端保存完、页面数据刷新后以服务端为准；失败时自动回到原顺序。
  const [view, setOptimistic] = useOptimistic(categories, (_, next: BoardCategory[]) => next);
  const [, startTransition] = useTransition();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const allItems = view.flatMap((c) => c.items);
  const filtering = filter !== "all";
  // 筛选时只留有匹配菜品的分类；排序菜单收起来（看着不全的列表排序会排错）。
  const shown = filtering ? view.map((c) => ({ ...c, items: c.items.filter(matches[filter]) })) : view;

  const reorder = (next: BoardCategory[], save: () => Promise<MenuActionResult>) =>
    startTransition(async () => {
      setOptimistic(next);
      const result = await save().catch(() => null); // 断网时退回原顺序并提示，不跳出错页
      if (!result?.ok) toast.error(t("failed"));
    });

  const moveCategory = (index: number, delta: number) => {
    const next = moved(view, index, delta);
    reorder(next, () => actions.reorderCategories(next.map((c) => c.id)));
  };

  const moveItem = (ci: number, ii: number, delta: number) => {
    const category = view[ci]!;
    const items = moved(category.items, ii, delta);
    const next = view.map((c, i) => (i === ci ? { ...c, items } : c));
    reorder(next, () => actions.reorderItems(category.id, items.map((x) => x.id)));
  };

  const remove = (id: number) =>
    startTransition(async () => {
      const result = await actions.deleteCategory(id).catch(() => null);
      if (result?.ok) {
        toast.success(t("categoryDeleted"));
        setDeleting(null);
      } else toast.error(result?.error === "notEmpty" ? t("errors.categoryNotEmpty") : t("failed"));
    });

  const newCategory = (
    <Button variant="outline" className="h-11" onClick={() => setAdding(true)} disabled={adding}>
      <FolderPlus aria-hidden />
      {t("newCategory")}
    </Button>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        titleInBar title={t("title")}
        description={t("description")}
        actions={
          view.length > 0 && (
            <>
              {newCategory}
              <Button nativeButton={false} render={<Link href="/hq/menu/items/new" />} className="h-11">
                <Plus aria-hidden />
                {t("newDish")}
              </Button>
            </>
          )
        }
      />

      {adding && (
        <div className="rounded-2xl border bg-card p-5 shadow-xs sm:p-6">
          <h2 className="mb-3 text-sm font-semibold">{t("newCategory")}</h2>
          <CategoryNameForm
            locales={locales}
            submitLabel={t("create")}
            onSubmit={actions.createCategory}
            onClose={() => setAdding(false)}
          />
        </div>
      )}

      {view.length === 0 && !adding && (
        <EmptyState icon={UtensilsCrossed} title={t("emptyTitle")} description={t("emptyBody")} action={newCategory} />
      )}

      {allItems.length > 0 && (
        <div role="group" aria-label={t("filterLabel")} className="inline-flex max-w-full flex-wrap rounded-xl border bg-muted/60 p-1">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                "inline-flex h-11 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                filter === f ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`filters.${f}`)}
              <span className="text-xs text-muted-foreground tabular-nums">{allItems.filter(matches[f]).length}</span>
            </button>
          ))}
        </div>
      )}

      {filter !== "all" && shown.every((c) => c.items.length === 0) && (
        <p className="rounded-2xl border border-dashed bg-card/60 px-5 py-10 text-center text-sm text-muted-foreground">
          {t(filter === "noPhoto" ? "noneWithoutPhoto" : "noneWithoutDescription")}
        </p>
      )}

      {shown.map((category, ci) => {
        if (filtering && category.items.length === 0) return null;
        const name = localize(category.name, locale) || t("untitled");
        const headingId = `category-${category.id}`;
        return (
          <section key={category.id} aria-labelledby={headingId} className="overflow-hidden rounded-2xl border bg-card shadow-xs">
            <header className="flex min-h-12 flex-wrap items-center gap-x-2.5 gap-y-1 border-b bg-muted/35 py-2.5 pr-2.5 pl-4 sm:pl-5">
              {renaming === category.id ? (
                <div className="w-full py-2 pr-2">
                  <CategoryNameForm
                    locales={locales}
                    initial={category.name}
                    submitLabel={t("save")}
                    onSubmit={(n) => actions.renameCategory(category.id, n)}
                    onClose={() => setRenaming(null)}
                  />
                </div>
              ) : (
                <>
                  <h2 id={headingId} className="truncate text-sm font-semibold tracking-tight">
                    {name}
                  </h2>
                  <span className="rounded-full bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border tabular-nums">
                    {category.items.length}
                  </span>
                  <MissingTranslations locales={category.missing} />
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      variant="ghost"
                      nativeButton={false}
                      render={<Link href={`/hq/menu/items/new?category=${category.id}`} />}
                      className="h-11"
                    >
                      <Plus aria-hidden />
                      {t("addDish")}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        disabled={filtering}
                        render={<Button variant="ghost" size="icon" className="size-11 text-muted-foreground" />}
                        aria-label={t("categoryActions", { category: name })}
                      >
                        <Ellipsis />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44">
                        <DropdownMenuItem className="h-11" onClick={() => setRenaming(category.id)}>
                          <Pencil aria-hidden />
                          {t("rename")}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="h-11" disabled={ci === 0} onClick={() => moveCategory(ci, -1)}>
                          <ArrowUp aria-hidden />
                          {t("moveUp")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="h-11"
                          disabled={ci === view.length - 1}
                          onClick={() => moveCategory(ci, 1)}
                        >
                          <ArrowDown aria-hidden />
                          {t("moveDown")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" className="h-11" onClick={() => setDeleting(category.id)}>
                          <Trash2 aria-hidden />
                          {t("delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </>
              )}
            </header>

            {deleting === category.id && (
              <div role="alert" className="flex flex-wrap items-center gap-3 border-b bg-destructive/5 px-4 py-3 sm:px-5">
                <p className="flex-1 text-sm">
                  {category.items.length > 0
                    ? t("deleteBlocked", { count: category.items.length })
                    : t("deleteConfirm", { category: name })}
                </p>
                <Button variant="ghost" className="h-11" onClick={() => setDeleting(null)}>
                  {category.items.length > 0 ? t("gotIt") : t("cancel")}
                </Button>
                {category.items.length === 0 && (
                  <Button variant="destructive" className="h-11" onClick={() => remove(category.id)}>
                    {t("delete")}
                  </Button>
                )}
              </div>
            )}

            {category.items.length === 0 ? (
              <p className="px-4 py-5 text-sm text-muted-foreground sm:px-5">{t("emptyCategory")}</p>
            ) : (
              <ul className="divide-y">
                {category.items.map((item, ii) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    locale={locale}
                    first={ii === 0}
                    last={ii === category.items.length - 1}
                    sortable={!filtering}
                    onMove={(delta) => moveItem(ci, ii, delta)}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ItemRow({
  item,
  locale,
  first,
  last,
  sortable,
  onMove,
}: {
  item: BoardItem;
  locale: Locale;
  first: boolean;
  last: boolean;
  sortable: boolean;
  onMove: (delta: number) => void;
}) {
  const t = useTranslations("HqMenu");
  const format = useFormatter();
  const name = localize(item.name, locale) || t("untitled");
  const description = localize(item.description, locale);
  return (
    <li className="flex items-center gap-1 pr-2 transition-colors hover:bg-muted/60 sm:pr-3">
      {/* 整行进编辑；右边单独的菜单做排序（链接不能嵌套按钮，所以并排放）。 */}
      <Link
        href={`/hq/menu/items/${item.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 outline-none focus-visible:bg-muted/60 sm:pl-5"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("text-sm font-medium [overflow-wrap:anywhere]", !item.isActive && "text-muted-foreground")}>{name}</span>
            {!item.isActive && (
              <span className="inline-flex h-5 items-center rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">
                {t("archived")}
              </span>
            )}
            <MissingTranslations locales={item.missing} />
          </div>
          {description && <p className="line-clamp-2 text-sm text-muted-foreground sm:line-clamp-1">{description}</p>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <DishTagList dish={item} />
            {item.optionGroupCount > 0 && <span className="text-xs text-muted-foreground">{t("optionGroups", { count: item.optionGroupCount })}</span>}
          </div>
        </div>
        <DishThumb src={item.imageUrl} className={cn(!item.isActive && "opacity-50")} />
        <span className="shrink-0 text-sm tabular-nums">
          {format.number(item.priceCents / 100, "price")}
        </span>
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon" className="size-11 text-muted-foreground" />}
          aria-label={t("dishActions", { dish: name })}
          disabled={!sortable || (first && last)}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem className="h-11" disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp aria-hidden />
            {t("moveUp")}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-11" disabled={last} onClick={() => onMove(1)}>
            <ArrowDown aria-hidden />
            {t("moveDown")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
