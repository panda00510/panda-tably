"use client";

import { Check, Minus, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import { checkSelection, type GuestDish, type GuestOptionGroup } from "../guest-types";
import { DishPhoto } from "./dish-photo";
import { useMoney } from "./use-money";

/**
 * 选项弹层：必选 / 可选 / 最多 N 个，实时显示总价；没选齐必选项时「加入」按钮不可点，并说明缺哪一组。
 * 规则和服务端的 priceSelection 一致，服务端提交时还会再校验一次，这里只是让食客少走弯路。
 */
export function OptionSheet({
  dish,
  open,
  onOpenChange,
  onAdd,
}: {
  dish: GuestDish | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (dish: GuestDish, selection: Record<string, string[]>, quantity: number) => void;
}) {
  const t = useTranslations("Guest");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        closeLabel={t("close")}
        className="max-h-[92dvh] gap-0 rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg"
      >
        <div aria-hidden className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/20" />
        {/* 内容用 key 重置：每次打开都是干净的选择。 */}
        {dish && <OptionForm key={dish.id} dish={dish} onAdd={onAdd} />}
      </SheetContent>
    </Sheet>
  );
}

function OptionForm({ dish, onAdd }: { dish: GuestDish; onAdd: (dish: GuestDish, selection: Record<string, string[]>, quantity: number) => void }) {
  const t = useTranslations("Guest");
  const locale = useLocale();
  const money = useMoney();
  const [selection, setSelection] = useState<Record<string, string[]>>({});
  const [quantity, setQuantity] = useState(1);
  const name = localize(dish.name, locale);
  const description = localize(dish.description, locale);

  const check = checkSelection(dish.optionGroups, selection);
  const missing = check.ok ? null : dish.optionGroups.find((g) => g.id === check.groupId);
  const unit = dish.priceCents + (check.ok ? check.deltaCents : 0);

  const toggle = (g: GuestOptionGroup, optionId: string) =>
    setSelection((prev) => {
      const cur = prev[g.id] ?? [];
      if (cur.includes(optionId)) return { ...prev, [g.id]: cur.filter((id) => id !== optionId) };
      if (g.maxSelect === 1) return { ...prev, [g.id]: [optionId] }; // 单选：换一个
      return cur.length >= g.maxSelect ? prev : { ...prev, [g.id]: [...cur, optionId] };
    });

  const hint = (g: GuestOptionGroup) =>
    g.minSelect === g.maxSelect
      ? t("pickExactly", { count: g.maxSelect })
      : g.minSelect === 0
        ? t("pickUpTo", { max: g.maxSelect })
        : t("pickRange", { min: g.minSelect, max: g.maxSelect });

  return (
    <>
      <SheetHeader className="flex-row items-start gap-3 border-b p-4 pr-14">
        <DishPhoto src={dish.imageUrl} className="size-16 shrink-0 rounded-xl" />
        <div className="min-w-0">
          <SheetTitle className="text-lg leading-snug font-semibold text-balance">{name}</SheetTitle>
          <SheetDescription className={cn("mt-0.5", !description && "sr-only")}>{description || name}</SheetDescription>
        </div>
      </SheetHeader>

      <div className="flex-1 space-y-6 overflow-y-auto px-4 py-5">
        {dish.optionGroups.map((g) => {
          const picks = selection[g.id] ?? [];
          const full = g.maxSelect > 1 && picks.length >= g.maxSelect;
          const satisfied = picks.length >= g.minSelect;
          return (
            <fieldset key={g.id} className="space-y-2.5">
              <legend className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 text-base font-semibold">{localize(g.name, locale)}</span>
                <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  {g.minSelect > 0 && (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-colors",
                        satisfied ? "bg-primary text-primary-foreground" : "bg-brand-soft text-brand",
                      )}
                    >
                      {satisfied && <Check aria-hidden className="size-3" />}
                      {t("required")}
                    </span>
                  )}
                  {hint(g)}
                </span>
              </legend>
              <div className="space-y-2">
                {g.options.map((o) => {
                  const checked = picks.includes(o.id);
                  return (
                    <label
                      key={o.id}
                      className={cn(
                        "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 shadow-xs transition-all duration-150 active:scale-[0.99] has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                        checked ? "border-primary bg-brand-soft ring-1 ring-primary/15" : "hover:border-primary/40",
                        full && !checked && "cursor-not-allowed opacity-50 active:scale-100",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={full && !checked}
                        onChange={() => toggle(g, o.id)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center border transition-colors",
                          g.maxSelect === 1 ? "rounded-full" : "rounded-md",
                          checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background",
                        )}
                      >
                        {checked && <Check className="size-3.5" />}
                      </span>
                      <span className="flex-1 text-base">{localize(o.name, locale)}</span>
                      {o.priceDeltaCents > 0 && <span className="text-sm text-muted-foreground tabular-nums">+{money(o.priceDeltaCents)}</span>}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
      </div>

      <SheetFooter className="gap-3 border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {/* 提示行始终占位，选齐前后弹层高度不跳动。 */}
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {missing && t("chooseGroup", { group: localize(missing.name, locale) })}
        </p>
        <div className="flex items-center gap-3">
          <div role="group" aria-label={t("quantity")} className="flex items-center rounded-full border bg-background shadow-xs">
            <button
              type="button"
              aria-label={t("fewer", { name })}
              disabled={quantity <= 1}
              onClick={() => setQuantity((q) => q - 1)}
              className="flex size-11 items-center justify-center rounded-full transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
            >
              <Minus aria-hidden className="size-4" />
            </button>
            <span key={quantity} aria-live="polite" className="min-w-7 text-center text-base font-semibold tabular-nums animate-pop-bump">
              {quantity}
            </span>
            <button
              type="button"
              aria-label={t("more", { name })}
              disabled={quantity >= 20}
              onClick={() => setQuantity((q) => q + 1)}
              className="flex size-11 items-center justify-center rounded-full transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
            >
              <Plus aria-hidden className="size-4" />
            </button>
          </div>
          <Button
            type="button"
            size="lg"
            disabled={!check.ok}
            onClick={() => onAdd(dish, selection, quantity)}
            className="h-12 flex-1 justify-between rounded-xl px-4 text-base shadow-sm transition-all active:scale-[0.98]"
          >
            <span>{t("addToCart")}</span>
            <span className="tabular-nums">{money(unit * quantity)}</span>
          </Button>
        </div>
      </SheetFooter>
    </>
  );
}
