import { ExternalLink } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { SetupChecklist } from "@/modules/branches/components";
import { loadChecklist } from "../../../../_setup/load";

type Props = PageProps<"/[locale]/branch/[branchId]/settings/setup">;

export default function SetupPage({ params }: Props) {
  return (
    <Suspense fallback={<SetupSkeleton />}>
      <Setup params={params} />
    </Suspense>
  );
}

async function Setup({ params }: Pick<Props, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  const staff = await requireRole("branch_manager");

  const [branch, checklist, t, locale] = await Promise.all([
    getBranch(id),
    loadChecklist(id, { admin: staff.role === "hq_admin" }),
    getTranslations("Setup"),
    getLocale(),
  ]);
  if (!branch) notFound();
  const name = localize(branch.name, locale);

  return (
    <div className="space-y-6">
      <PageHeader
        titleInBar title={t("title")}
        description={checklist.next ? t("description", { branch: name }) : t("complete", { branch: name })}
        actions={
          branch.isActive ? (
            <Button variant="outline" className="h-9" nativeButton={false} render={<Link href={`/book/${branch.slug}`} />}>
              <ExternalLink aria-hidden />
              {t("viewGuestPage")}
            </Button>
          ) : null
        }
      />
      <SetupChecklist progress={checklist} hrefs={checklist.hrefs} />
    </div>
  );
}

function SetupSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-[28rem] w-full rounded-2xl" />
    </div>
  );
}
