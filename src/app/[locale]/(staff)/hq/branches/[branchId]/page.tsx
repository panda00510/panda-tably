import { Clock } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import { isDbId } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import { getBranch, getBrandSettings } from "@/modules/branches";
import { BranchActiveToggle, BranchForm } from "@/modules/branches/components";
import { setBranchActiveAction, updateBranchAction } from "../actions";
import { orderedLocales, timeZoneOptions } from "../time-zones";

export default function EditBranchPage({ params }: PageProps<"/[locale]/hq/branches/[branchId]">) {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
      <EditBranch params={params} />
    </Suspense>
  );
}

async function EditBranch({ params }: Pick<PageProps<"/[locale]/hq/branches/[branchId]">, "params">) {
  await requireRole("hq_admin");
  const id = Number((await params).branchId);
  if (!isDbId(id)) notFound();
  const [branch, settings, t, locale] = await Promise.all([
    getBranch(id),
    getBrandSettings(),
    getTranslations("BranchForm"),
    getLocale(),
  ]);
  if (!branch) notFound();

  return (
    <div className="space-y-8">
      <PageHeader
        title={localize(branch.name, locale)}
        description={t("editDescription")}
        actions={
          <>
            {!branch.isActive && <BranchStatusBadge status="paused" />}
            <Button variant="outline" nativeButton={false} render={<Link href={`/branch/${id}/settings/hours`} />} className="h-9">
              <Clock aria-hidden />
              {t("hoursLink")}
            </Button>
          </>
        }
      />
      <BranchForm
        mode="edit"
        initial={{ slug: branch.slug, name: branch.name, address: branch.address, phone: branch.phone, timezone: branch.timezone }}
        locales={orderedLocales(settings)}
        timeZones={timeZoneOptions(branch.timezone)}
        action={updateBranchAction.bind(null, id)}
        cancelHref="/hq/branches"
      />
      <BranchActiveToggle isActive={branch.isActive} action={setBranchActiveAction.bind(null, id)} />
    </div>
  );
}
