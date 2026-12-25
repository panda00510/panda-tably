"use client";

import { KeyRound, MoreHorizontal, Pencil, Plus, Search, UserCheck, UserCog, UserX } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { StaffRole } from "../schema";
import { pageOfStaff } from "./staff-filter";
import { ResetPasswordPanel, StaffFormPanel, ToggleActivePanel, type BranchOption } from "./staff-panels";

/** 页面（服务端）传给列表的一行：日期是 ISO 字符串，不含任何密码相关字段。 */
export type StaffRow = {
  id: number;
  name: string;
  email: string;
  role: StaffRole;
  branchId: number | null;
  branchName: string | null;
  locale: string;
  isActive: boolean;
  lastLoginAt: string | null;
  isSelf: boolean;
  canManage: boolean;
};

type Panel = { kind: "create" } | { kind: "edit" | "reset" | "toggle"; id: number };

const ROLE_STYLE: Record<StaffRole, string> = {
  hq_admin: "bg-brand-soft text-brand ring-1 ring-primary/15",
  branch_manager: "bg-secondary text-secondary-foreground",
  branch_staff: "bg-muted text-muted-foreground",
};

const Badge = ({ className, children }: { className: string; children: React.ReactNode }) => (
  <span className={cn("inline-flex h-6 max-w-full items-center rounded-full px-2.5 text-xs font-medium", className)}>
    <span className="truncate">{children}</span>
  </span>
);

export function StaffManager({
  rows,
  branches,
  creatableRoles,
  lockedBranchId,
  showBranch,
}: {
  rows: StaffRow[];
  branches: BranchOption[];
  /** 当前页面 / 操作者能建的角色。 */
  creatableRoles: StaffRole[];
  /** 门店页里新建和编辑都固定在这家门店。 */
  lockedBranchId: number | null;
  showBranch: boolean;
}) {
  const t = useTranslations("StaffAdmin");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [reloads, setReloads] = useState(0); // 「载入最新内容」：换个 key 让编辑面板按最新的行重开
  // 关闭动画播放期间 panel 已经是 null，内容还要留着，否则面板会先变成一片空白再滑走。
  const [last, setLast] = useState(panel);
  if (panel && panel !== last) setLast(panel);
  const view = panel ?? last;
  const row = view && view.kind !== "create" ? rows.find((r) => r.id === view.id) : undefined;
  const close = () => setPanel(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const shown = pageOfStaff(rows, query, page);

  const newButton = (
    <Button className="h-9" onClick={() => setPanel({ kind: "create" })}>
      <Plus aria-hidden />
      {t("newAccount")}
    </Button>
  );

  return (
    <div className="space-y-4">
      {rows.length === 0 ? (
        <EmptyState icon={UserCog} title={t("emptyTitle")} description={t("emptyBody")} action={newButton} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {rows.length > 8 && (
              <span className="relative min-w-0 flex-1 basis-56 sm:max-w-xs">
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label={t("search")}
                  placeholder={t("search")}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(1);
                  }}
                  className="h-10 pl-9"
                />
              </span>
            )}
            <p role="status" className="mr-auto text-sm text-muted-foreground">
              {t("count", { count: shown.total })}
            </p>
            {newButton}
          </div>
          {shown.total === 0 ? (
            <p className="rounded-2xl border border-dashed px-5 py-10 text-center text-sm text-muted-foreground">{t("noMatch")}</p>
          ) : (
            <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-xs">
              {shown.rows.map((r) => (
                <StaffItem key={r.id} r={r} showBranch={showBranch} onAction={(kind) => setPanel({ kind, id: r.id })} />
              ))}
            </ul>
          )}
          {shown.pages > 1 && (
            <nav aria-label={t("pagination")} className="flex items-center justify-center gap-3">
              <Button variant="outline" className="h-10" disabled={shown.page === 1} onClick={() => setPage(shown.page - 1)}>
                {t("previous")}
              </Button>
              <span className="text-sm text-muted-foreground tabular-nums">{t("page", { page: shown.page, pages: shown.pages })}</span>
              <Button variant="outline" className="h-10" disabled={shown.page === shown.pages} onClick={() => setPage(shown.page + 1)}>
                {t("next")}
              </Button>
            </nav>
          )}
        </>
      )}

      <Sheet open={panel !== null && (panel.kind === "create" || row !== undefined)} onOpenChange={(open) => !open && close()}>
        <SheetContent side="right" closeLabel={t("closePanel")} className="data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
          {/* key：换了账号或换了操作就重新挂载，草稿（含密码）不会带到下一次。 */}
          {view?.kind === "create" && (
            <StaffFormPanel key="create" row={null} roles={creatableRoles} branches={branches} lockedBranchId={lockedBranchId} onDone={close} />
          )}
          {view?.kind === "edit" && row && (
            <StaffFormPanel
              key={`edit-${row.id}-${reloads}`}
              row={row}
              roles={creatableRoles}
              branches={branches}
              lockedBranchId={lockedBranchId}
              onDone={close}
              onReload={() => setReloads((n) => n + 1)}
            />
          )}
          {view?.kind === "reset" && row && <ResetPasswordPanel key={`reset-${row.id}`} row={row} onDone={close} />}
          {view?.kind === "toggle" && row && <ToggleActivePanel key={`toggle-${row.id}`} row={row} onDone={close} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function StaffItem({ r, showBranch, onAction }: { r: StaffRow; showBranch: boolean; onAction: (kind: "edit" | "reset" | "toggle") => void }) {
  const t = useTranslations("StaffAdmin");
  const roles = useTranslations("Roles");
  const format = useFormatter();
  const lastSeen = r.lastLoginAt ? format.dateTime(new Date(r.lastLoginAt), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : t("neverSignedIn");

  return (
    <li className={cn("flex items-start gap-3 px-4 py-3.5 sm:items-center sm:px-5", !r.isActive && "bg-muted/30")}>
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-sm font-semibold text-brand ring-1 ring-primary/15">
        {Array.from(r.name.trim())[0]?.toUpperCase() ?? "?"}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight">
          <span title={r.name} className={cn("truncate", !r.isActive && "text-muted-foreground")}>{r.name}</span>
          {r.isSelf && <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">{t("you")}</span>}
        </p>
        <p title={r.email} className="truncate text-sm text-muted-foreground">{r.email}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge className={ROLE_STYLE[r.role]}>{roles(r.role)}</Badge>
          {showBranch && r.branchName && <Badge className="bg-muted text-muted-foreground">{r.branchName}</Badge>}
          {r.isActive ? (
            <Badge className="bg-brand-soft text-brand ring-1 ring-primary/15">{t("statusActive")}</Badge>
          ) : (
            <Badge className="bg-destructive/10 text-destructive">{t("statusDisabled")}</Badge>
          )}
        </div>
        {/* 手机宽度：最近登录放在徽章下面一行；更宽时放右侧 */}
        <p className="mt-1.5 text-xs text-muted-foreground sm:hidden">{t("lastSignIn", { when: lastSeen })}</p>
      </div>
      <p className="hidden w-56 shrink-0 text-right text-xs text-muted-foreground sm:block">{t("lastSignIn", { when: lastSeen })}</p>
      <div className="size-10 shrink-0">
        {r.canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon" className="size-10 rounded-xl text-muted-foreground" />}
              aria-label={t("actionsFor", { name: r.name })}
              title={t("actionsFor", { name: r.name })}
            >
              <MoreHorizontal aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem className="h-9" onClick={() => onAction("edit")}>
                <Pencil aria-hidden className="size-4" />
                {t("edit")}
              </DropdownMenuItem>
              <DropdownMenuItem className="h-9" onClick={() => onAction("reset")}>
                <KeyRound aria-hidden className="size-4" />
                {t("resetPassword")}
              </DropdownMenuItem>
              {/* 不能停用自己：菜单里干脆不给这一项（服务端也会拒绝） */}
              {!r.isSelf && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className={cn("h-9", r.isActive && "text-destructive")} onClick={() => onAction("toggle")}>
                    {r.isActive ? <UserX aria-hidden className="size-4" /> : <UserCheck aria-hidden className="size-4" />}
                    {r.isActive ? t("disable") : t("enable")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}
