"use client";

import { Check, Minus, Plus, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { localize } from "@/i18n/localized-text";
import { cn } from "@/lib/utils";
import { allergenText, DishTagList } from "@/modules/hq-menu/components";
import { checkSelection, NOTE_MAX, type GuestDish, type GuestOptionGroup } from "../guest-types";
import { CloseSheetButton } from "./sheet-close";
import { useMoney } from "./use-money";

type AddDish = (dish: GuestDish, selection: Record<string, string[]>, quantity: number, note: string) => void;

/**
 * 菜品详情弹层：大图、完整描述、标签和过敏原、选项、给厨房的备注、数量。
 * 没选齐必选项时「加入」按钮不可点，并说明缺哪一组；规则和服务端的 priceSelection 一致，服务端还会再校验一次。
 * dish 由外面按 id 从最新菜单里取：弹层开着时售罄或改价，这里马上跟着变。
 */
export function DishSheet({
  dish,
  soldOut,
  open,
  onOpenChange,
  onAdd,
  addLabel,
}: {
  dish: GuestDish | null;
  soldOut: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: AddDish;
  /** 「加入」按钮上的字；不传是客人页的「加入购物车」。员工代点传自己的。 */
  addLabel?: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" showCloseButton={false} className="max-h-[92dvh] gap-0 overflow-hidden rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg">
        <CloseSheetButton />
        {/* 内容用 key 重置：每次打开都是干净的选择。 */}
        {dish && <DishForm key={dish.id} dish={dish} soldOut={soldOut} onAdd={onAdd} addLabel={addLabel} />}
      </SheetContent>
    </Sheet>
  );
}

function DishForm({ dish, soldOut, onAdd, addLabel }: { dish: GuestDish; soldOut: boolean; onAdd: AddDish; addLabel?: string }) {
  const t = useTranslations("Guest");
  const td = useTranslations("DishTags");
  const locale = useLocale();
  const money = useMoney();
  const [selection, setSelection] = useState<Record<string, string[]>>({});
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState("");
  const [broken, setBroken] = useState(false);
  const [openedPrice] = useState(dish.priceCents);
  const name = localize(dish.name, locale);
  const description = localize(dish.description, locale);
  const allergens = allergenText(dish.allergens, td, locale);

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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {dish.imageUrl && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={dish.imageUrl} alt="" onError={() => setBroken(true)} className="aspect-[4/3] max-h-[40dvh] w-full bg-muted object-cover" />
        ) : (
          <div aria-hidden className="mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-muted-foreground/20" />
        )}
        <div className="space-y-6 px-4 py-5">
          <header className="space-y-2">
            <SheetTitle className="pr-12 text-xl leading-snug font-semibold text-balance break-words">{name}</SheetTitle>
            <p className="text-lg font-semibold tabular-nums">{money(dish.priceCents)}</p>
            {dish.priceCents !== openedPrice && (
              <p role="status" className="text-sm font-medium text-status-dining-foreground">
                {t("priceChanged")}
              </p>
            )}
            <SheetDescription className={cn("text-base leading-relaxed break-words", !description && "sr-only")}>{description || name}</SheetDescription>
            <DishTagList dish={{ spiceLevel: dish.spiceLevel, tags: dish.tags, allergens: [] }} />
            <div className="flex gap-2.5 rounded-2xl border bg-muted/40 p-3 text-sm">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-dining-foreground" />
              <p>
                <span className="font-medium">{allergens ?? t("allergensUnknown")}</span>
                <span className="block text-muted-foreground">{t("allergyAdvice")}</span>
              </p>
            </div>
          </header>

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
                        "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 shadow-xs transition-all active:scale-[0.99] has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                        checked ? "border-primary bg-brand-soft ring-1 ring-primary/15" : "hover:border-primary/40",
                        full && !checked && "cursor-not-allowed opacity-50 active:scale-100",
                      )}
                    >
                      <input
                        // 必选的单选组是单选框；可不选的要能再点一下取消，仍用复选框。
                        type={g.minSelect === 1 && g.maxSelect === 1 ? "radio" : "checkbox"}
                        name={`option-${g.id}`}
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
          <div className="space-y-2">
            <label htmlFor="dish-note" className="flex items-baseline justify-between gap-3">
              <span className="text-base font-semibold">{t("noteLabel")}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {note.length}/{NOTE_MAX}
              </span>
            </label>
            <Textarea id="dish-note" value={note} maxLength={NOTE_MAX} rows={2} placeholder={t("notePlaceholder")} onChange={(e) => setNote(e.target.value)} className="min-h-20 rounded-xl text-base md:text-base" />
          </div>
        </div>
      </div>

      <SheetFooter className="gap-3 border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {/* 有必选项时提示行始终占位，选齐前后弹层高度不跳动；没有必选项就不留空白。 */}
        {dish.optionGroups.some((g) => g.minSelect > 0) && (
          <p role="status" className="min-h-5 text-sm text-muted-foreground">
            {!soldOut && missing && t("chooseGroup", { group: localize(missing.name, locale) })}
          </p>
        )}
        <div className="flex items-center gap-3">
          <div role="group" aria-label={t("quantity")} className="flex items-center rounded-xl border bg-background shadow-xs">
            <button
              type="button"
              aria-label={t("fewer", { name })}
              disabled={quantity <= 1}
              onClick={() => setQuantity((q) => q - 1)}
              className="flex size-11 items-center justify-center rounded-xl transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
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
              className="flex size-11 items-center justify-center rounded-xl transition-all outline-none hover:bg-muted active:scale-90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
            >
              <Plus aria-hidden className="size-4" />
            </button>
          </div>
          <Button
            type="button"
            size="lg"
            disabled={!check.ok || soldOut}
            onClick={() => onAdd(dish, selection, quantity, note)}
            className="h-12 flex-1 justify-between rounded-xl px-4 text-base shadow-sm transition-all active:scale-[0.98]"
          >
            <span>{soldOut ? t("soldOut") : (addLabel ?? t("addToCart"))}</span>
            <span className="tabular-nums">{money(unit * quantity)}</span>
          </Button>
        </div>
      </SheetFooter>
    </>
  );
}
