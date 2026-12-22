import { Flame } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { allergenText, dishTagLabels, type DishTags } from "../tags";

/**
 * 一道菜的标签行：招牌、辣度（几个火苗）、饮食标记，后面接一句过敏原。什么都没填就什么都不渲染。
 * 菜单后台和食客点单页共用；服务端、客户端组件都能用。
 */
export function DishTagList({ dish, className }: { dish: DishTags; className?: string }) {
  const t = useTranslations("DishTags");
  const locale = useLocale();
  const labels = dishTagLabels(dish, t);
  const allergens = allergenText(dish.allergens, t, locale);
  if (labels.length === 0 && !allergens) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs", className)}>
      {labels.map((l) =>
        l.kind === "spice" ? (
          <span key="spice" className="inline-flex h-5 items-center gap-1 text-muted-foreground">
            <span aria-hidden className="inline-flex text-destructive">
              {Array.from({ length: l.value }, (_, i) => (
                <Flame key={i} className="size-3" />
              ))}
            </span>
            {l.label}
          </span>
        ) : (
          <span
            key={l.value}
            className={cn(
              "inline-flex h-5 items-center rounded-md px-1.5 font-medium",
              l.value === "signature" ? "bg-brand-soft text-brand" : "border text-muted-foreground",
            )}
          >
            {l.label}
          </span>
        ),
      )}
      {allergens && <span className="text-muted-foreground">{allergens}</span>}
    </div>
  );
}
