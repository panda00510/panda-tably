import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireBranchAccess } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { listKitchenTickets } from "@/modules/qr-ordering";
import { KitchenBoard, KitchenSkeleton } from "@/modules/qr-ordering/components";
import { acknowledgeCancelAction, markServedAction, serveLineAction, undoLineAction, undoServedAction } from "./actions";

export default function KitchenPage({ params }: PageProps<"/[locale]/branch/[branchId]/kitchen">) {
  return (
    <Suspense fallback={<KitchenSkeleton />}>
      <Kitchen params={params} />
    </Suspense>
  );
}

// 出单列表：厨房 / 吧台看的待出菜单。本店所有员工都能看、能标记已出。
async function Kitchen({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/kitchen">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  await requireBranchAccess(id); // proxy 之外的第二道检查
  const branch = await getBranch(id);
  if (!branch) notFound();

  const initial = await listKitchenTickets(id);

  return (
    <div className="lg:-mx-4 lg:-mt-4">
      <KitchenBoard
        initial={initial}
        pollUrl={`/api/branch/${id}/kitchen`}
        actions={{
          markServed: markServedAction.bind(null, id),
          undo: undoServedAction.bind(null, id),
          serveLine: serveLineAction.bind(null, id),
          undoLine: undoLineAction.bind(null, id),
          acknowledge: acknowledgeCancelAction.bind(null, id),
        }}
      />
    </div>
  );
}
