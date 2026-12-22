import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { listBranches } from "@/modules/branches";
import { BranchList, BranchListSkeleton } from "./_components/branch-list";

export default function BookPage() {
  return (
    <Suspense fallback={<BranchListSkeleton />}>
      <Branches />
    </Suspense>
  );
}

async function Branches() {
  await connection(); // 门店列表是运行时数据，不在构建时预渲染
  const [branches, t] = await Promise.all([listBranches(), getTranslations("Booking")]);
  // 只有一家在营业就直接进订座页（页面里对应地不再显示「换一家」）。
  if (branches.length === 1) redirect(`/book/${branches[0]!.slug}`);

  return (
    <div className="space-y-5 animate-fade-up motion-reduce:animate-none">
      <div className="space-y-1">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("choose")}</p>
      </div>
      <BranchList branches={branches} />
    </div>
  );
}
