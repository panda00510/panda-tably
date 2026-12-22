import { FolderPlus } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { requireRole } from "@/modules/auth";
import { getBrandSettings } from "@/modules/branches";
import { listCategories } from "@/modules/hq-menu";
import { ItemEditor } from "@/modules/hq-menu/components";
import { orderedLocales } from "../../../branches/time-zones";
import { saveItemAction } from "../../actions";
import { categoryOptions } from "../categories";

export default function NewItemPage({ searchParams }: PageProps<"/[locale]/hq/menu/items/new">) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
      <NewItem searchParams={searchParams} />
    </Suspense>
  );
}

async function NewItem({ searchParams }: Pick<PageProps<"/[locale]/hq/menu/items/new">, "searchParams">) {
  await requireRole("hq_admin");
  const [categories, settings, t, locale, query] = await Promise.all([
    listCategories(),
    getBrandSettings(),
    getTranslations("ItemEditor"),
    getLocale(),
    searchParams,
  ]);
  const wanted = Number(query.category);
  const categoryId = categories.some((c) => c.id === wanted) ? wanted : (categories[0]?.id ?? null);

  return (
    <div className="space-y-8">
      <PageHeader titleInBar title={t("newTitle")} description={t("newDescription")} />
      {categories.length === 0 ? (
        <EmptyState
          icon={FolderPlus}
          title={t("noCategoriesTitle")}
          description={t("noCategoriesBody")}
          action={
            <Button nativeButton={false} render={<Link href="/hq/menu" />} className="h-9">
              {t("backToMenu")}
            </Button>
          }
        />
      ) : (
        // 从不同分类的「加菜品」进来时，预选的分类要跟着变（Next 会保留离开过的页面状态）
        <ItemEditor
          key={categoryId}
          mode="create"
          initial={{ categoryId, name: {}, description: {}, priceCents: null, imageUrl: null, optionGroups: [], spiceLevel: null, tags: [], allergens: [] }}
          categories={categoryOptions(categories, locale as Locale)}
          locales={orderedLocales(settings)}
          save={saveItemAction.bind(null, null)}
        />
      )}
    </div>
  );
}
