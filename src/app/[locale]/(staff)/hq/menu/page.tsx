import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { requireRole } from "@/modules/auth";
import { getBrandSettings } from "@/modules/branches";
import { itemTexts, listCategories, listItems, missingLocales } from "@/modules/hq-menu";
import { MenuBoard, type BoardCategory } from "@/modules/hq-menu/components";
import { orderedLocales } from "../branches/time-zones";
import {
  createCategoryAction,
  deleteCategoryAction,
  renameCategoryAction,
  reorderCategoriesAction,
  reorderItemsAction,
} from "./actions";

export default function HqMenuPage() {
  return (
    <Suspense fallback={<MenuSkeleton />}>
      <Menu />
    </Suspense>
  );
}

async function Menu() {
  await requireRole("hq_admin"); // proxy 之外的第二道检查
  const [categories, items, settings] = await Promise.all([
    listCategories(),
    listItems({ includeArchived: true }),
    getBrandSettings(),
  ]);
  const locales = orderedLocales(settings);

  const board: BoardCategory[] = categories.map((c) => ({
    id: c.id,
    name: c.name,
    missing: missingLocales([c.name], locales),
    items: items
      .filter((i) => i.categoryId === c.id)
      .map((i) => ({
        id: i.id,
        name: i.name,
        description: i.description,
        lacksDescription: locales.some((l) => !i.description[l]?.trim()),
        spiceLevel: i.spiceLevel,
        tags: i.tags,
        allergens: i.allergens,
        priceCents: i.priceCents,
        imageUrl: i.imageUrl,
        isActive: i.isActive,
        optionGroupCount: i.optionGroups.length,
        missing: missingLocales(itemTexts(i), locales),
      })),
  }));

  return (
    <MenuBoard
      categories={board}
      locales={locales}
      actions={{
        createCategory: createCategoryAction,
        renameCategory: renameCategoryAction,
        deleteCategory: deleteCategoryAction,
        reorderCategories: reorderCategoriesAction,
        reorderItems: reorderItemsAction,
      }}
    />
  );
}

function MenuSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      {[3, 2].map((rows, i) => (
        <div key={i} className="divide-y rounded-2xl border bg-card">
          <div className="px-5 py-3.5">
            <Skeleton className="h-4 w-28" />
          </div>
          {Array.from({ length: rows }, (_, j) => (
            <div key={j} className="flex items-center gap-3 px-5 py-3">
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-4 w-64 max-w-full" />
              </div>
              <Skeleton className="h-4 w-14" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
