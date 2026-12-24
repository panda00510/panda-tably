"use client";

import { Armchair, Ellipsis, FolderPlus, LayoutGrid, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { confirmLeave } from "@/components/unsaved";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Link } from "@/i18n/navigation";
import { localize, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import type { TablesActionResult } from "../form-errors";
import { AreaNameForm } from "./area-name-form";
import { FloorPlan, seatsLabel, type PlanTable } from "./floor-plan";
import { TablePanel, type PanelActions, type PanelTable } from "./table-panel";

export type EditorArea = { id: number; name: LocalizedText };
export type EditorTable = {
  id: number;
  areaId: number;
  code: string;
  capacityMin: number;
  capacityMax: number;
  posX: number | null;
  posY: number | null;
  isActive: boolean;
  qrToken: string;
};
export type TablesEditorActions = PanelActions & {
  createArea: (name: LocalizedText) => Promise<TablesActionResult>;
  renameArea: (id: number, name: LocalizedText) => Promise<TablesActionResult>;
  deleteArea: (id: number) => Promise<TablesActionResult>;
  moveTable: (id: number, x: number, y: number) => Promise<TablesActionResult>;
};

type Panel = { kind: "new" } | { kind: "edit"; id: number } | null;

type Props = {
  areas: EditorArea[];
  tables: EditorTable[];
  /** 品牌启用的语种，默认语种第一个（区域名称每个语种一个输入框）。 */
  locales: Locale[];
  /** 站点地址（不带结尾斜杠），二维码里的链接 = guestBase + /t/<token>。 */
  guestBase: string;
  /** 二维码打印页地址；带 ?table=<id> 只打印一张。 */
  qrSheetHref: string;
  actions: TablesEditorActions;
};

/** 桌台与平面图设置：区域（增删改名）、桌台（增改归档、容量）、拖拽摆位、二维码。 */
export function TablesEditor({ areas, tables, locales, guestBase, qrSheetHref, actions }: Props) {
  const t = useTranslations("TablesEditor");
  const locale = useLocale() as Locale;
  // 挪动先在界面上生效，服务端保存完、页面数据刷新后以服务端为准；失败时自动退回原位。
  const [view, setOptimistic] = useOptimistic(tables, (list, m: { id: number; x: number; y: number }) =>
    list.map((x) => (x.id === m.id ? { ...x, posX: m.x, posY: m.y } : x)),
  );
  const [, startTransition] = useTransition();
  const [areaPick, setAreaPick] = useState<number | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [addingArea, setAddingArea] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  // 窄屏上面板排在平面图下面：选中桌子后把它滚进视野（已经在视野里就不动）。
  const panelKey = panel ? (panel.kind === "new" ? "new" : panel.id) : null;
  useEffect(() => {
    if (panelKey !== null) panelRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [panelKey]);

  const area = areas.find((a) => a.id === areaPick) ?? areas[0] ?? null;
  const areaName = (a: EditorArea) => localize(a.name, locale) || t("untitledArea");
  const inArea = area ? view.filter((x) => x.areaId === area.id) : [];
  const active = inArea.filter((x) => x.isActive);
  const placed: PlanTable[] = active
    .filter((x) => x.posX !== null)
    .map((x) => ({ id: x.id, code: x.code, capacityMin: x.capacityMin, capacityMax: x.capacityMax, x: x.posX!, y: x.posY! }));
  const unplaced = active.filter((x) => x.posX === null);
  const archived = inArea.filter((x) => !x.isActive);
  const seats = active.reduce((sum, x) => sum + x.capacityMax, 0);

  // 面板里的桌台已经被删或归档到别的区域时，面板自动收起。
  const editing = panel?.kind === "edit" ? view.find((x) => x.id === panel.id) : undefined;
  const panelTable: PanelTable | null = editing
    ? { ...editing, placed: editing.posX !== null }
    : null;
  const selectedId = editing?.isActive ? editing.id : null;

  const move = (id: number, x: number, y: number) =>
    startTransition(async () => {
      setOptimistic({ id, x, y });
      const result = await actions.moveTable(id, x, y).catch(() => null);
      if (!result?.ok) toast.error(result ? t(`errors.${result.error}`) : t("errors.failed"));
    });

  const removeArea = () =>
    startTransition(async () => {
      if (!area) return;
      const result = await actions.deleteArea(area.id).catch(() => null);
      if (result?.ok) {
        toast.success(t("areaDeleted"));
        setDeleting(false);
        setAreaPick(null);
        setPanel(null);
      } else toast.error(result ? t(`errors.${result.error}`) : t("errors.failed"));
    });

  // 换一张桌编辑 / 换区域前，先问一句没保存的改动。
  const open = (next: Panel) => {
    if (panel?.kind === "edit" && next?.kind === "edit" && next.id === panel.id) return;
    if (confirmLeave()) setPanel(next);
  };

  const newArea = (variant: "default" | "outline") => (
    <Button
      variant={variant}
      className="h-11"
      disabled={addingArea}
      onClick={() => {
        if (!confirmLeave()) return;
        setPanel(null);
        setAddingArea(true);
      }}
    >
      <FolderPlus aria-hidden />
      {t("newArea")}
    </Button>
  );

  const select = (a: EditorArea) => {
    if (a.id === area?.id || !confirmLeave()) return;
    setAreaPick(a.id);
    setPanel(null);
    setRenaming(false);
    setDeleting(false);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            {areas.length > 0 && newArea("outline")}
            {view.some((x) => x.isActive) && (
              <Button variant="outline" className="h-11" nativeButton={false} render={<Link href={qrSheetHref} />}>
                <Printer aria-hidden />
                {t("printAll")}
              </Button>
            )}
          </>
        }
      />

      {addingArea && (
        <div className="rounded-2xl border bg-card p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-semibold">{t("newArea")}</h2>
          <AreaNameForm
            locales={locales}
            submitLabel={t("create")}
            onSubmit={async (name) => {
              const result = await actions.createArea(name);
              if (result.ok && result.id) {
                setAreaPick(result.id);
                setPanel(null);
              }
              return result;
            }}
            onClose={() => setAddingArea(false)}
          />
        </div>
      )}

      {areas.length === 0 && !addingArea && (
        <EmptyState icon={LayoutGrid} title={t("emptyTitle")} description={t("emptyBody")} action={newArea("default")} />
      )}

      {area && (
        <div className="space-y-4">
          <div role="tablist" aria-label={t("areasLabel")} className="flex gap-1 overflow-x-auto rounded-xl border bg-muted/60 p-1">
            {areas.map((a) => {
              const count = view.filter((x) => x.areaId === a.id && x.isActive).length;
              const current = a.id === area.id;
              return (
                <button
                  key={a.id}
                  role="tab"
                  type="button"
                  aria-selected={current}
                  onClick={() => select(a)}
                  className={cn(
                    "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    current ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {areaName(a)}
                  <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]">
            <section aria-label={areaName(area)} className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {renaming ? (
                  <div className="w-full rounded-2xl border bg-card p-4">
                    <AreaNameForm
                      locales={locales}
                      initial={area.name}
                      submitLabel={t("save")}
                      onSubmit={(name) => actions.renameArea(area.id, name)}
                      onClose={() => setRenaming(false)}
                    />
                  </div>
                ) : (
                  <>
                    <h2 className="truncate text-sm font-semibold">{areaName(area)}</h2>
                    <p className="text-sm text-muted-foreground">{t("summary", { tables: active.length, seats })}</p>
                    <div className="ml-auto flex items-center gap-1">
                      <Button className="h-11" onClick={() => open({ kind: "new" })}>
                        <Plus aria-hidden />
                        {t("addTable")}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={<Button variant="ghost" size="icon" className="size-11 text-muted-foreground" />}
                          aria-label={t("areaActions", { area: areaName(area) })}
                        >
                          <Ellipsis />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-44">
                          <DropdownMenuItem className="h-11" onClick={() => setRenaming(true)}>
                            <Pencil aria-hidden />
                            {t("rename")}
                          </DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" className="h-11" onClick={() => setDeleting(true)}>
                            <Trash2 aria-hidden />
                            {t("deleteArea")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </>
                )}
              </div>

              {deleting && (
                <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-destructive/5 px-4 py-3">
                  <p className="flex-1 text-sm">
                    {inArea.length > 0
                      ? t("deleteBlocked", { count: inArea.length })
                      : t("deleteConfirm", { area: areaName(area) })}
                  </p>
                  <Button variant="ghost" className="h-11" onClick={() => setDeleting(false)}>
                    {inArea.length > 0 ? t("gotIt") : t("cancel")}
                  </Button>
                  {inArea.length === 0 && (
                    <Button variant="destructive" className="h-11" onClick={removeArea}>
                      {t("deleteArea")}
                    </Button>
                  )}
                </div>
              )}

              {active.length > 0 ? (
                <>
                  <FloorPlan
                    tables={placed}
                    selectedId={selectedId}
                    onSelect={(id) => open({ kind: "edit", id })}
                    onMove={move}
                  />
                  <p className="text-sm text-muted-foreground">{t("planHint")}</p>
                </>
              ) : (
                <EmptyState
                  icon={Armchair}
                  title={t("noTablesTitle", { area: areaName(area) })}
                  description={t("noTablesBody")}
                  action={
                    <Button className="h-11" onClick={() => open({ kind: "new" })}>
                      <Plus aria-hidden />
                      {t("addTable")}
                    </Button>
                  }
                />
              )}

              {unplaced.length > 0 && (
                <TableChips title={t("unplaced")} hint={t("unplacedHint")} tables={unplaced} onPick={(id) => open({ kind: "edit", id })} selectedId={editing?.id} />
              )}
              {archived.length > 0 && (
                <details className="group rounded-2xl border bg-card">
                  <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-4 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    {t("archivedTitle")}
                    <span className="text-muted-foreground tabular-nums">{archived.length}</span>
                  </summary>
                  <div className="border-t p-4">
                    <TableChips tables={archived} onPick={(id) => open({ kind: "edit", id })} selectedId={editing?.id} />
                  </div>
                </details>
              )}
            </section>

            <div ref={panelRef} className="min-w-0 scroll-mb-6">
              {panel?.kind === "new" && (
                <TablePanel
                  key={`new-${area.id}`}
                  mode={{ kind: "new", areaId: area.id }}
                  areas={areas.map((a) => ({ id: a.id, label: areaName(a) }))}
                  guestBase={guestBase}
                  printHref={(id) => `${qrSheetHref}?table=${id}`}
                  actions={actions}
                  onSaved={(id) => setPanel({ kind: "edit", id })}
                  onClose={() => setPanel(null)}
                />
              )}
              {panelTable && (
                <TablePanel
                  // 内容变了（保存、换二维码、归档）就整个重新挂载：Next 会保留离开过的页面，不重置的话会带着旧草稿。
                  key={`${panelTable.id}:${panelTable.areaId}:${panelTable.code}:${panelTable.capacityMin}:${panelTable.capacityMax}:${panelTable.isActive}:${panelTable.placed}:${panelTable.qrToken}`}
                  mode={{ kind: "edit", table: panelTable }}
                  areas={areas.map((a) => ({ id: a.id, label: areaName(a) }))}
                  guestBase={guestBase}
                  printHref={(id) => `${qrSheetHref}?table=${id}`}
                  actions={actions}
                  onSaved={(id) => setPanel({ kind: "edit", id })}
                  onClose={() => setPanel(null)}
                />
              )}
              {!panel && (
                <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("panelEmpty")}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TableChips({
  title,
  hint,
  tables,
  selectedId,
  onPick,
}: {
  title?: string;
  hint?: string;
  tables: EditorTable[];
  selectedId?: number;
  onPick: (id: number) => void;
}) {
  return (
    <div className="space-y-2">
      {title && (
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
        </div>
      )}
      <ul className="flex flex-wrap gap-2">
        {tables.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              onClick={() => onPick(x.id)}
              aria-pressed={selectedId === x.id}
              className={cn(
                "inline-flex h-11 items-center gap-2 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                selectedId === x.id ? "border-primary bg-brand-soft" : "hover:bg-muted",
              )}
            >
              <span className="font-medium">{x.code}</span>
              <span className="text-muted-foreground tabular-nums">{seatsLabel(x)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
