"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { ALLERGENS } from "@/modules/hq-menu/components";
import { filterCount, NO_FILTERS, type MenuFilters } from "./menu-filter";
import { CloseSheetButton } from "./sheet-close";

const DIETS = ["vegetarian", "vegan", "halal"] as const;

const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

/** 筛选弹层：素食 / 纯素 / 清真 / 不辣 / 不含某种过敏原。改一下菜单立刻跟着变，底部说还剩几道。 */
export function FilterSheet({
  open,
  onOpenChange,
  filters,
  onChange,
  left,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filters: MenuFilters;
  onChange: (filters: MenuFilters) => void;
  left: number;
}) {
  const t = useTranslations("Guest.filters");
  const td = useTranslations("DishTags");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" showCloseButton={false} className="max-h-[88dvh] gap-0 rounded-t-3xl p-0 sm:mx-auto sm:max-w-lg">
        <CloseSheetButton />
        <SheetHeader className="border-b p-4 pr-16">
          <SheetTitle className="text-lg font-semibold">{t("title")}</SheetTitle>
          <SheetDescription>{t("body")}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <Group label={t("diet")}>
            {DIETS.map((tag) => (
              <Chip key={tag} on={filters.diet.includes(tag)} onClick={() => onChange({ ...filters, diet: toggle(filters.diet, tag) })}>
                {td(`diet.${tag}`)}
              </Chip>
            ))}
            <Chip on={filters.notSpicy} onClick={() => onChange({ ...filters, notSpicy: !filters.notSpicy })}>
              {td("spice.0")}
            </Chip>
          </Group>
          <Group label={t("without")}>
            {ALLERGENS.map((a) => (
              <Chip key={a} on={filters.without.includes(a)} onClick={() => onChange({ ...filters, without: toggle(filters.without, a) })}>
                {t("no", { name: td(`allergen.${a}`) })}
              </Chip>
            ))}
          </Group>
        </div>
        <SheetFooter className="flex-row gap-3 border-t bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button type="button" variant="outline" disabled={filterCount(filters) === 0} onClick={() => onChange(NO_FILTERS)} className="h-12 rounded-xl px-5 text-base">
            {t("clear")}
          </Button>
          <Button type="button" onClick={() => onOpenChange(false)} className="h-12 flex-1 rounded-xl text-base">
            {t("show", { count: left })}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="space-y-2">
      <p className="text-sm font-semibold">{label}</p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full border px-4 text-sm font-medium outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
        on ? "border-primary bg-brand-soft text-brand" : "bg-card text-muted-foreground hover:bg-muted",
      )}
    >
      {on && <Check aria-hidden className="size-3.5" />}
      {children}
    </button>
  );
}
