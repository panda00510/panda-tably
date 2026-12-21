"use client";

import { Minus, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import type { GuestDish } from "../guest-types";
import { DishPhoto } from "./dish-photo";
import { useMoney } from "./use-money";

/**
 * 菜品卡片：左边文字（名称、描述、价格），右边方图，+ 按钮压在图的右下角。
 * 免选项的菜：点 + 变成「− 数量 +」步进器；有选项的菜：点 + 打开选项弹层，已点份数显示成角标。
 * 已加入购物车的菜品带品牌色轻描边高亮，售罄的菜整张卡片变灰、没有 + 按钮。
 */
export function DishCard({
  dish,
  soldOut,
  quantity,
  onBump,
  onPickOptions,
}: {
  dish: GuestDish;
  soldOut: boolean;
  quantity: number;
  onBump: (dish: GuestDish, delta: 1 | -1) => void;
  onPickOptions: (dish: GuestDish) => void;
}) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const money = useMoney();
  const name = localize(dish.name, locale);
  const description = localize(dish.description, locale);
  const hasOptions = dish.optionGroups.length > 0;
  const inCart = !soldOut && quantity > 0;

  return (
    <li
      className={cn(
        "group flex gap-3.5 rounded-2xl border bg-card p-3.5 shadow-xs transition-all duration-200 motion-reduce:transition-none",
        soldOut
          ? "bg-muted/45"
          : inCart
            ? "border-primary/45 shadow-sm ring-1 ring-primary/15"
            : "hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md motion-reduce:hover:translate-y-0",
      )}
    >
      <div className={cn("flex min-w-0 flex-1 flex-col", soldOut && "opacity-60")}>
        <div className="flex items-start gap-2">
          <h3 className="text-base leading-snug font-semibold text-balance">{name}</h3>
        </div>
        {description && <p className="mt-1 line-clamp-2 text-sm leading-snug text-muted-foreground">{description}</p>}
        <p className="mt-auto pt-2.5 text-base font-semibold tabular-nums">
          {hasOptions && <span className="mr-1 text-xs font-normal text-muted-foreground">{t("from")}</span>}
          <span className={cn(inCart && "text-brand")}>{money(dish.priceCents)}</span>
        </p>
      </div>

      <div className="relative size-24 shrink-0 self-start sm:size-28">
        <div className="size-full overflow-hidden rounded-xl">
          <DishPhoto
            src={dish.imageUrl}
            className={cn(
              "size-full rounded-xl transition-transform duration-300 motion-reduce:transition-none",
              soldOut ? "opacity-60 grayscale" : "group-hover:scale-105 motion-reduce:group-hover:scale-100",
            )}
          />
        </div>
        {soldOut ? (
          <span className="absolute inset-x-2 bottom-2 rounded-lg bg-foreground/80 px-1.5 py-0.5 text-center text-xs font-medium text-background backdrop-blur-xs">
            {t("soldOut")}
          </span>
        ) : quantity > 0 && !hasOptions ? (
          <div
            role="group"
            aria-label={name}
            className="absolute -right-1.5 -bottom-2.5 flex items-center rounded-full border border-primary/25 bg-card shadow-md animate-in fade-in zoom-in-90 duration-150 motion-reduce:animate-none"
          >
            <StepButton label={t("fewer", { name })} onClick={() => onBump(dish, -1)}>
              <Minus aria-hidden className="size-4" />
            </StepButton>
            <span key={quantity} aria-live="polite" className="min-w-5 text-center text-sm font-semibold tabular-nums animate-pop-bump">
              {quantity}
            </span>
            <StepButton label={t("more", { name })} onClick={() => onBump(dish, 1)} disabled={quantity >= 20}>
              <Plus aria-hidden className="size-4" />
            </StepButton>
          </div>
        ) : (
          <button
            type="button"
            aria-label={t("add", { name })}
            onClick={() => (hasOptions ? onPickOptions(dish) : onBump(dish, 1))}
            className="absolute -right-1.5 -bottom-2.5 flex size-11 items-center justify-center rounded-full border border-primary/20 bg-card text-primary shadow-md outline-none transition-all duration-150 select-none hover:border-primary/45 hover:bg-brand-soft hover:shadow-lg focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-90 motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <Plus aria-hidden className="size-5" />
            {quantity > 0 && (
              <span
                key={quantity}
                className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground tabular-nums shadow-xs animate-pop-bump"
              >
                {quantity}
              </span>
            )}
          </button>
        )}
      </div>
    </li>
  );
}

function StepButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="relative flex size-11 items-center justify-center rounded-full text-primary outline-none transition-all select-none hover:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-90 disabled:opacity-40"
    >
      {children}
    </button>
  );
}
