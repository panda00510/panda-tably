import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { requireRole } from "@/modules/auth";
import { localize } from "@/i18n/localized-text";
import { getBrandSettings, listBranches } from "@/modules/branches";
import { BranchForm } from "@/modules/branches/components";
import { createBranchAction } from "../actions";
import { orderedLocales, timeZoneOptions } from "../time-zones";

export default async function NewBranchPage() {
  const t = await getTranslations("BranchForm");
  return (
    <div className="space-y-8">
      <PageHeader titleInBar title={t("newTitle")} description={t("newDescription")} />
      <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
        <NewBranchForm />
      </Suspense>
    </div>
  );
}

async function NewBranchForm() {
  await requireRole("hq_admin");
  const [settings, branches, locale] = await Promise.all([getBrandSettings(), listBranches({ includeInactive: true }), getLocale()]);
  return (
    <BranchForm
      mode="create"
      initial={{ slug: "", name: {}, address: {}, phone: null, timezone: "Asia/Singapore" }}
      locales={orderedLocales(settings)}
      timeZones={timeZoneOptions("Asia/Singapore")}
      action={createBranchAction}
      cancelHref="/hq/branches"
      copySources={branches.map((b) => ({ id: b.id, name: localize(b.name, locale) }))}
    />
  );
}
