import { useTranslations } from "next-intl";
import { connection } from "next/server";
import { Suspense } from "react";
import { Link } from "@/i18n/navigation";
import { listBranches } from "@/modules/branches";
import { MyBookings } from "@/modules/reservation/components";
import { myBookingsAction } from "./book/actions";
import { BranchList, BranchListSkeleton } from "./book/_components/branch-list";
import { GuestHeader } from "./book/_components/guest-header";

// 首页给食客：有哪几家店、现在开没开、几点营业、订座、回到自己的订座。员工入口只在页脚。
export default function Home() {
  const t = useTranslations("Home");
  return (
    <div className="flex flex-1 flex-col bg-background bg-ambient-pandan text-foreground">
      <GuestHeader />
      <main className="mx-auto w-full max-w-4xl flex-1 space-y-5 px-4 py-6 sm:py-10">
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{t("title")}</h1>
          <p className="text-muted-foreground text-pretty">{t("intro")}</p>
        </div>
        <MyBookings load={myBookingsAction} />
        <Suspense fallback={<BranchListSkeleton />}>
          <Restaurants />
        </Suspense>
      </main>
      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-4xl justify-end px-4 py-2">
          <Link href="/login" className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
            {t("staffPortal")}
          </Link>
        </div>
      </footer>
    </div>
  );
}

async function Restaurants() {
  await connection(); // 营业状态是运行时数据
  return <BranchList branches={await listBranches()} />;
}
