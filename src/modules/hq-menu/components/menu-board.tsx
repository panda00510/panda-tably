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
import { CURRENCY } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { MenuActionResult } from "../form-errors";
import { CategoryNameForm } from "./category-name-form";
import { DishThumb } from "./dish-thumb";
import { MissingTranslations } from "./missing-translations";

export type BoardItem = {
  id: number;
  name: LocalizedText;
  priceCents: number;
  imageUrl: string | null;
  isActive: boolean;
  optionGroupCount: number;
  missing: string[];
};
export type BoardCategory = { id: number; name: LocalizedText; missing: string[]; items: BoardItem[] };

export type MenuBoardActions = {
  createCategory: (name: LocalizedText) => Promise<MenuActionResult>;
  renameCategory: (id: number, name: LocalizedText) => Promise<MenuActionResult>;
  deleteCategory: (id: number) => Promise<MenuActionResult>;
  reorderCategories: (ids: number[]) => Promise<MenuActionResult>;
  reorderItems: (categoryId: number, ids: number[]) => Promise<MenuActionResult>;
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
    <Button variant="outline" className="h-9" onClick={() => setAdding(true)} disabled={adding}>
      <FolderPlus aria-hidden />
      {t("newCategory")}
    </Button>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          view.length > 0 && (
            <>
              {newCategory}
              <Button nativeButton={false} render={<Link href="/hq/menu/items/new" />} className="h-9">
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

      {view.map((category, ci) => {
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
                      className="h-8"
                    >
                      <Plus aria-hidden />
                      {t("addDish")}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button variant="ghost" size="icon" className="size-8 text-muted-foreground" />}
                        aria-label={t("categoryActions", { category: name })}
                      >
                        <Ellipsis />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44">
                        <DropdownMenuItem className="h-9" onClick={() => setRenaming(category.id)}>
                          <Pencil aria-hidden />
                          {t("rename")}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="h-9" disabled={ci === 0} onClick={() => moveCategory(ci, -1)}>
                          <ArrowUp aria-hidden />
                          {t("moveUp")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="h-9"
                          disabled={ci === view.length - 1}
                          onClick={() => moveCategory(ci, 1)}
                        >
                          <ArrowDown aria-hidden />
                          {t("moveDown")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" className="h-9" onClick={() => setDeleting(category.id)}>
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
                <Button variant="ghost" className="h-8" onClick={() => setDeleting(null)}>
                  {category.items.length > 0 ? t("gotIt") : t("cancel")}
                </Button>
                {category.items.length === 0 && (
                  <Button variant="destructive" className="h-8" onClick={() => remove(category.id)}>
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
  onMove,
}: {
  item: BoardItem;
  locale: Locale;
  first: boolean;
  last: boolean;
  onMove: (delta: number) => void;
}) {
  const t = useTranslations("HqMenu");
  const format = useFormatter();
  const name = localize(item.name, locale) || t("untitled");
  return (
    <li className="flex items-center gap-1 pr-2 transition-colors hover:bg-muted/60 sm:pr-3">
      {/* 整行进编辑；右边单独的菜单做排序（链接不能嵌套按钮，所以并排放）。 */}
      <Link
        href={`/hq/menu/items/${item.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 outline-none focus-visible:bg-muted/60 sm:pl-5"
      >
        <DishThumb src={item.imageUrl} className={cn(!item.isActive && "opacity-50")} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("truncate text-sm font-medium", !item.isActive && "text-muted-foreground")}>{name}</span>
            {!item.isActive && (
              <span className="inline-flex h-5 items-center rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">
                {t("archived")}
              </span>
            )}
            <MissingTranslations locales={item.missing} />
          </div>
          <p className="truncate text-sm text-muted-foreground">
            {item.optionGroupCount > 0 ? t("optionGroups", { count: item.optionGroupCount }) : t("noOptions")}
          </p>
        </div>
        <span className="shrink-0 text-sm tabular-nums">
          {format.number(item.priceCents / 100, { style: "currency", currency: CURRENCY })}
        </span>
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon" className="size-8 text-muted-foreground" />}
          aria-label={t("dishActions", { dish: name })}
          disabled={first && last}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem className="h-9" disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp aria-hidden />
            {t("moveUp")}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-9" disabled={last} onClick={() => onMove(1)}>
            <ArrowDown aria-hidden />
            {t("moveDown")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
