"use client";

import { Minus, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import { DishTagList } from "@/modules/hq-menu/components";
import type { GuestDish } from "../guest-types";
import { useMoney } from "./use-money";

/**
 * 菜单上的一道菜。有照片的是图卡（招牌菜用大图），没有照片（或图片打不开）的就是一张纯文字卡，不放占位灰块。
 * 点卡片任意处看详情（大图、完整描述、过敏原、备注）；免选项的菜点 + 一下就加入购物车，原地变「− 数量 +」。
 * 有选项的菜点 + 打开详情，已点份数显示成角标。售罄的菜变灰、没有 +，仍可点开看。
 */
export function DishCard({
  dish,
  soldOut,
  quantity,
  hint,
  onBump,
  onOpen,
}: {
  dish: GuestDish;
  soldOut: boolean;
  quantity: number;
  /** 筛选时的提醒（「过敏原未注明，请问服务员」）。 */
  hint?: string;
  onBump: (dish: GuestDish, delta: 1 | -1) => void;
  onOpen: (dish: GuestDish) => void;
}) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const money = useMoney();
  const [broken, setBroken] = useState<string | null>(null);
  const name = localize(dish.name, locale);
  const description = localize(dish.description, locale);
  const hasOptions = dish.optionGroups.length > 0;
  const inCart = !soldOut && quantity > 0;
  const signature = dish.tags.includes("signature");
  const photo = dish.imageUrl && broken !== dish.imageUrl ? dish.imageUrl : null;
  const price = money(dish.priceCents);

  const image = (className: string) => (
    // 图片地址可能是总部填的任意 https 域名，不走 next/image；本站上传的已经压到 200KB 以内。
    // eslint-disable-next-line @next/next/no-img-element
    <img src={photo!} alt="" loading="lazy" onError={() => setBroken(photo)} className={cn("aspect-[4/3] rounded-xl bg-muted object-cover", soldOut && "opacity-60 grayscale", className)} />
  );

  return (
    <li
      className={cn(
        "relative flex flex-col rounded-2xl border bg-card p-3.5 shadow-xs transition-colors",
        soldOut ? "bg-muted/45" : inCart ? "border-primary/45 ring-1 ring-primary/15" : signature ? "border-primary/25" : "hover:border-primary/35",
      )}
    >
      <button
        type="button"
        aria-label={t("details", { name })}
        onClick={() => onOpen(dish)}
        className="absolute inset-0 z-[1] cursor-pointer rounded-2xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      {/* 招牌菜的大图只在单列（手机）上用；两列时用小图，免得旁边那张卡被拉出一大块空白 */}
      {photo && signature && image("mb-3 w-full md:hidden")}
      <div className="flex gap-3">
        <div className={cn("min-w-0 flex-1", soldOut && "text-muted-foreground")}>
          <h3 className="text-base leading-snug font-semibold text-balance break-words">{name}</h3>
          {description && <p className="mt-1 line-clamp-2 text-sm leading-snug break-words text-muted-foreground">{description}</p>}
          <DishTagList dish={dish} className="mt-1.5" />
          {hint && <p className="mt-1.5 text-xs font-medium text-status-dining-foreground">{hint}</p>}
        </div>
        {photo && image(cn("w-28 shrink-0 self-start sm:w-32", signature && "hidden md:block"))}
      </div>
      <div className={cn("mt-auto flex min-h-11 items-center justify-between gap-3", photo ? "pt-2" : "pt-0.5")}>
        <p className={cn("text-base font-semibold tabular-nums", inCart && "text-brand", soldOut && "text-muted-foreground")}>
          {hasOptions ? t("priceFrom", { price }) : price}
        </p>
        {/* 按钮要盖在「看详情」那层上面；那层自己也要盖过带透明度的售罄图片 */}
        <div className="relative z-[2]">
          {soldOut ? (
            <span className="inline-flex h-8 items-center rounded-full bg-foreground/80 px-3 text-xs font-medium text-background">{t("soldOut")}</span>
          ) : quantity > 0 && !hasOptions ? (
            <div role="group" aria-label={name} className="flex items-center rounded-xl border border-primary/25 bg-card shadow-sm animate-in fade-in zoom-in-90 motion-reduce:animate-none">
              <StepButton label={t("fewer", { name })} onClick={() => onBump(dish, -1)}>
                <Minus aria-hidden className="size-4" />
              </StepButton>
              <span key={quantity} aria-live="polite" className="min-w-6 text-center text-base font-semibold tabular-nums animate-pop-bump motion-reduce:animate-none">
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
              onClick={() => (hasOptions ? onOpen(dish) : onBump(dish, 1))}
              className="relative flex size-11 items-center justify-center rounded-full border border-primary/25 bg-card text-primary shadow-sm outline-none transition-all select-none hover:border-primary/45 hover:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-90 motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <Plus aria-hidden className="size-5" />
              {quantity > 0 && (
                <span key={quantity} className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground tabular-nums animate-pop-bump motion-reduce:animate-none">
                  {quantity}
                </span>
              )}
            </button>
          )}
        </div>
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
      className="flex size-11 items-center justify-center rounded-xl text-primary outline-none transition-all select-none hover:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-90 disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100"
    >
      {children}
    </button>
  );
}
