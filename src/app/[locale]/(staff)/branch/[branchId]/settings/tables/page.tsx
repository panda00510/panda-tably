import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchTimeZone } from "@/components/branch-time-zone";
import { orderedLocales } from "@/app/[locale]/(staff)/hq/branches/time-zones";
import { Skeleton } from "@/components/ui/skeleton";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { getBranch, getBrandSettings } from "@/modules/branches";
import { listAreas, listTables } from "@/modules/branch-tables";
import { TablesEditor } from "@/modules/branch-tables/components";
import {
  createAreaAction,
  createTableAction,
  deleteAreaAction,
  moveTableAction,
  placeTableAction,
  regenerateQrAction,
  renameAreaAction,
  setTableActiveAction,
  updateTableAction,
} from "./actions";
import { guestBaseUrl } from "./guest-base";

export default function TablesPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/tables">) {
  return (
    <Suspense fallback={<TablesSkeleton />}>
      <Tables params={params} />
    </Suspense>
  );
}

async function Tables({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/tables">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const [branch, areas, tables, settings, guestBase] = await Promise.all([
    getBranch(id),
    listAreas(id),
    listTables(id, { includeArchived: true }),
    getBrandSettings(),
    guestBaseUrl(),
  ]);
  if (!branch) notFound();

  return (
    <BranchTimeZone timeZone={branch.timezone}>
      <TablesEditor
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        tables={tables.map((x) => ({
          id: x.id,
          areaId: x.areaId,
          code: x.code,
          capacityMin: x.capacityMin,
          capacityMax: x.capacityMax,
          posX: x.posX,
          posY: x.posY,
          isActive: x.isActive,
          qrToken: x.qrToken,
        }))}
        locales={orderedLocales(settings)}
        guestBase={guestBase}
        qrSheetHref={`/branch/${id}/settings/tables/qr`}
        actions={{
          createArea: createAreaAction.bind(null, id),
          renameArea: renameAreaAction.bind(null, id),
          deleteArea: deleteAreaAction.bind(null, id),
          createTable: createTableAction.bind(null, id),
          updateTable: updateTableAction.bind(null, id),
          moveTable: moveTableAction.bind(null, id),
          placeTable: placeTableAction.bind(null, id),
          setActive: setTableActiveAction.bind(null, id),
          regenerateQr: regenerateQrAction.bind(null, id),
        }}
      />
    </BranchTimeZone>
  );
}

function TablesSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-11 w-72 max-w-full rounded-lg" />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <Skeleton className="h-96 w-full rounded-xl" />
        <Skeleton className="h-48 w-full rounded-xl" />
      </div>
    </div>
  );
}
