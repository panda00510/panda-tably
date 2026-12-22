import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { isDbId } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import { getBrandSettings } from "@/modules/branches";
import { getItem, listCategories } from "@/modules/hq-menu";
import { ItemArchiveToggle, ItemEditor } from "@/modules/hq-menu/components";
import { orderedLocales } from "../../../branches/time-zones";
import { saveItemAction, setItemActiveAction } from "../../actions";
import { categoryOptions } from "../categories";

export default function EditItemPage({ params }: PageProps<"/[locale]/hq/menu/items/[itemId]">) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
      <EditItem params={params} />
    </Suspense>
  );
}

async function EditItem({ params }: Pick<PageProps<"/[locale]/hq/menu/items/[itemId]">, "params">) {
  await requireRole("hq_admin");
  const id = Number((await params).itemId);
  if (!isDbId(id)) notFound();
  const [item, categories, settings, t, locale] = await Promise.all([
    getItem(id),
    listCategories(),
    getBrandSettings(),
    getTranslations("ItemEditor"),
    getLocale(),
  ]);
  if (!item) notFound();

  return (
    <div className="space-y-8">
      <PageHeader title={localize(item.name, locale as Locale) || t("newTitle")} description={t("editDescription")} />
      {/* 按更新时间做 key：别人改过这道菜时，编辑器丢掉旧状态、显示最新数据 */}
      <ItemEditor
        key={item.updatedAt.toISOString()}
        mode="edit"
        initial={item}
        categories={categoryOptions(categories, locale as Locale)}
        locales={orderedLocales(settings)}
        save={saveItemAction.bind(null, id)}
      />
      <ItemArchiveToggle isActive={item.isActive} action={setItemActiveAction.bind(null, id)} />
    </div>
  );
}
