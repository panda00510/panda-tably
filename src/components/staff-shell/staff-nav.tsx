"use client";

import { Armchair, CalendarClock, CalendarDays, CalendarOff, Check, ChefHat, ChevronsUpDown, Clock, Landmark, LayoutDashboard, LayoutGrid, LogOut, Menu, Percent, Search, Store, UserCog, UtensilsCrossed, Users, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { CommandPalette, type CommandEntry } from "./command-palette";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import type { StaffRole } from "@/modules/auth";

export type NavBranch = { id: number; name: string; isActive: boolean };
type NavStaff = { name: string; role: StaffRole; branchId: number | null };
type Props = {
  staff: NavStaff;
  branches: NavBranch[];
  logoutAction: () => Promise<void>;
  saveLocaleAction: (locale: Locale) => Promise<void>;
};

// 当前所在的工作区：总部，或某家门店。由地址决定，刷新、分享链接都不会丢。
type Workspace = { kind: "hq" } | { kind: "branch"; id: number };
function workspaceOf(pathname: string): Workspace {
  const id = pathname.match(/^\/branch\/(\d+)/)?.[1];
  return id ? { kind: "branch", id: Number(id) } : { kind: "hq" };
}

// 侧栏导航。后续里程碑的页面做好一个，就在这里加一项（还没做的页面不放，避免点进 404）。
// match：哪些地址算「在这一项里」（例如总部的新建 / 编辑门店页都高亮「门店」）。
type NavItem = { href: string; label: "dashboard" | "branches" | "menu" | "members" | "overview" | "reservations" | "kitchen" | "openingHours" | "bookingRules" | "specialDates" | "tables" | "taxRules" | "staff"; icon: LucideIcon; match: (path: string) => boolean };
type NavSection = { title: "sectionManagement" | "sectionOperations" | "sectionSettings"; items: NavItem[] };

function navSections(ws: Workspace, role: StaffRole): NavSection[] {
  if (ws.kind === "hq") {
    return [
      {
        title: "sectionManagement",
        items: [
          { href: "/hq", label: "dashboard", icon: LayoutDashboard, match: (p) => p === "/hq" },
          { href: "/hq/branches", label: "branches", icon: Store, match: (p) => p.startsWith("/hq/branches") },
          { href: "/hq/menu", label: "menu", icon: UtensilsCrossed, match: (p) => p.startsWith("/hq/menu") },
          { href: "/hq/members", label: "members", icon: Users, match: (p) => p.startsWith("/hq/members") },
          { href: "/hq/staff", label: "staff", icon: UserCog, match: (p) => p.startsWith("/hq/staff") },
        ],
      },
    ];
  }
  const base = `/branch/${ws.id}`;
  const operations: NavItem[] = [
    { href: base, label: "overview", icon: LayoutGrid, match: (p) => p === base },
    // 预订管理是现场操作（入座、改约、取消），本店所有员工都能进。
    { href: `${base}/reservations`, label: "reservations", icon: CalendarDays, match: (p) => p === `${base}/reservations` },
    // 出单（厨房 / 吧台）也是现场操作，本店所有员工都能进。
    { href: `${base}/kitchen`, label: "kitchen", icon: ChefHat, match: (p) => p === `${base}/kitchen` },
    // 估清是现场操作，本店所有员工都能进菜单页；上下架开关只对经理显示。
    { href: `${base}/menu`, label: "menu", icon: UtensilsCrossed, match: (p) => p === `${base}/menu` },
  ];
  const sections: NavSection[] = [{ title: "sectionOperations", items: operations }];
  // 设置类页面只给分店经理及以上（和 proxy 的权限规则一致）。
  if (role !== "branch_staff") {
    const hours = `${base}/settings/hours`;
    const special = `${base}/settings/special-dates`;
    const rules = `${base}/settings/booking-rules`;
    const tables = `${base}/settings/tables`;
    const tax = `${base}/settings/tax`;
    const staff = `${base}/settings/staff`;
    sections.push({
      title: "sectionSettings",
      items: [
        { href: hours, label: "openingHours", icon: Clock, match: (p) => p === hours },
        { href: special, label: "specialDates", icon: CalendarOff, match: (p) => p === special },
        { href: rules, label: "bookingRules", icon: CalendarClock, match: (p) => p === rules },
        { href: tables, label: "tables", icon: Armchair, match: (p) => p.startsWith(tables) },
        { href: tax, label: "taxRules", icon: Percent, match: (p) => p === tax },
        { href: staff, label: "staff", icon: UserCog, match: (p) => p === staff },
      ],
    });
  }
  return sections;
}

export function StaffNav(props: Props) {
  const t = useTranslations("StaffShell");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const ws = workspaceOf(pathname);
  const sections = navSections(ws, props.staff.role);
  const primaryTabs = sections[0]?.items.slice(0, 4) ?? [];
  const commandEntries: CommandEntry[] = sections.flatMap((s) =>
    s.items.map((item) => ({
      id: item.href,
      label: t(item.label),
      sublabel: t(s.title),
      href: item.href,
      icon: item.icon,
    })),
  );

  return (
    <>
      {/* 平板横屏（≥1024px）和桌面：固定侧栏 */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex print:hidden">
        <SidebarBody {...props} pathname={pathname} onOpenPalette={() => setPaletteOpen(true)} />
      </aside>

      {/* 更窄的屏幕：玻璃态顶栏 + 左侧抽屉 + 底部原生感 Tab 导航 */}
      <header className="sticky top-0 z-40 flex h-14 items-center gap-2.5 border-b border-border/70 bg-background/85 px-2.5 backdrop-blur-md lg:hidden print:hidden">
        <Button variant="ghost" size="icon" className="size-10 rounded-xl" aria-label={t("openMenu")} onClick={() => setOpen(true)}>
          <Menu className="size-5" />
        </Button>
        <BrandMark size="sm" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">{workspaceName(ws, props.branches, t)}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9 rounded-xl text-muted-foreground"
          aria-label={t("quickJump")}
          onClick={() => setPaletteOpen(true)}
        >
          <Search className="size-4" />
        </Button>
        <ThemeToggle />
      </header>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" closeLabel={t("closeMenu")} className="w-72 gap-0 bg-sidebar p-0 text-sidebar-foreground">
          <SheetTitle className="sr-only">{t("navLabel")}</SheetTitle>
          <SidebarBody
            {...props}
            pathname={pathname}
            onNavigate={() => setOpen(false)}
            onOpenPalette={() => {
              setOpen(false);
              setPaletteOpen(true);
            }}
          />
        </SheetContent>
      </Sheet>

      {/* 移动端底部原生感主 Tab 栏：高频现场/总部核心页面单手直达 */}
      {primaryTabs.length > 0 && (
        <nav
          aria-label={t("navLabel")}
          className="fixed inset-x-0 bottom-0 z-40 border-t border-border/75 bg-background/90 backdrop-blur-xl lg:hidden print:hidden"
        >
          <ul className="mx-auto grid max-w-lg grid-cols-4 px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {primaryTabs.map((item) => {
              const active = item.match(pathname);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      active ? "text-brand" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-7 w-11 items-center justify-center rounded-full transition-colors",
                        active && "bg-brand-soft",
                      )}
                    >
                      <item.icon aria-hidden className="size-4.5" />
                    </span>
                    <span className="max-w-full truncate px-1">{t(item.label)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        entries={commandEntries}
        branches={props.branches}
        canSwitchWorkspace={props.staff.role === "hq_admin"}
      />
    </>
  );
}

function workspaceName(ws: Workspace, branches: NavBranch[], t: ReturnType<typeof useTranslations<"StaffShell">>) {
  if (ws.kind === "hq") return t("headquarters");
  return branches.find((b) => b.id === ws.id)?.name ?? t("branchFallback", { id: ws.id });
}

function SidebarBody({
  staff,
  branches,
  logoutAction,
  saveLocaleAction,
  pathname,
  onNavigate,
  onOpenPalette,
}: Props & { pathname: string; onNavigate?: () => void; onOpenPalette?: () => void }) {
  const t = useTranslations("StaffShell");
  const roles = useTranslations("Roles");
  const ws = workspaceOf(pathname);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2.5 px-4">
        <BrandMark size="sm" />
        <span className="text-sm font-semibold tracking-tight">Panda Tably</span>
      </div>

      <div className="space-y-2 px-3 pb-3">
        <WorkspaceSwitcher staff={staff} branches={branches} ws={ws} onNavigate={onNavigate} />
        {onOpenPalette && (
          <button
            type="button"
            onClick={onOpenPalette}
            className="flex h-9 w-full items-center gap-2 rounded-xl border border-sidebar-border/80 bg-background/70 px-2.5 text-xs text-muted-foreground transition-colors outline-none hover:border-primary/35 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Search aria-hidden className="size-3.5 shrink-0" />
            <span className="flex-1 truncate text-left">{t("quickJump")}</span>
            <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          </button>
        )}
      </div>

      <nav aria-label={t("navLabel")} className="flex-1 space-y-5 overflow-y-auto px-3 py-1">
        {navSections(ws, staff.role).map((section) => (
          <div key={section.title} className="space-y-1">
            <p className="px-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
              {t(section.title)}
            </p>
            <div className="space-y-0.5">
              {section.items.map((item) => {
                const active = item.match(pathname);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-sm transition-all duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      active
                        ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground shadow-xs"
                        : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                    )}
                  >
                    {active && <span aria-hidden className="absolute top-1.5 bottom-1.5 left-0 w-1 rounded-r-full bg-primary" />}
                    <item.icon aria-hidden className={cn("size-4 shrink-0 transition-colors", active ? "text-brand" : "group-hover:text-foreground")} />
                    <span className="truncate">{t(item.label)}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="space-y-3 border-t border-sidebar-border p-3">
        <div className="flex items-center gap-2.5 rounded-xl border border-sidebar-border/80 bg-card/80 p-2 shadow-xs">
          <div
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-semibold text-brand ring-1 ring-primary/15"
          >
            {initials(staff.name)}
          </div>
          <div className="min-w-0 flex-1">
            <p title={staff.name} className="truncate text-sm font-medium">{staff.name}</p>
            <p title={roles(staff.role)} className="truncate text-xs text-muted-foreground">{roles(staff.role)}</p>
          </div>
          <form action={logoutAction}>
            <Button type="submit" variant="ghost" size="icon" className="size-8 rounded-lg text-muted-foreground hover:text-destructive" aria-label={t("signOut")} title={t("signOut")}>
              <LogOut className="size-4" />
            </Button>
          </form>
        </div>
        <div className="flex items-center gap-2">
          <LocaleSwitcher onSave={saveLocaleAction} className="flex min-w-0 flex-1 [&_select]:w-full [&_select]:rounded-xl [&_select]:bg-card/80" />
          <ThemeToggle />
        </div>
      </div>
    </div>
  );
}

/** 总部管理员可在总部和各门店之间切换；分店角色只显示自己的门店，不能切换。 */
function WorkspaceSwitcher({ staff, branches, ws, onNavigate }: { staff: NavStaff; branches: NavBranch[]; ws: Workspace; onNavigate?: () => void }) {
  const t = useTranslations("StaffShell");
  const router = useRouter();
  const current = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-brand-soft text-brand">
        {ws.kind === "hq" ? <Landmark aria-hidden className="size-4" /> : <Store aria-hidden className="size-4" />}
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-semibold tracking-tight" title={workspaceName(ws, branches, t)}>
          {workspaceName(ws, branches, t)}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {ws.kind === "hq" ? t("brandWide") : t("branch")}
        </span>
      </span>
    </>
  );

  if (staff.role !== "hq_admin") {
    return <div className="flex items-center gap-2.5 rounded-xl border border-sidebar-border/80 bg-card/80 p-2 shadow-xs">{current}</div>;
  }

  const go = (href: string) => {
    onNavigate?.();
    router.push(href);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("switchWorkspace")}
        className="flex w-full items-center gap-2.5 rounded-xl border border-sidebar-border/80 bg-card/90 p-2 shadow-xs transition-all outline-none hover:border-primary/35 hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:border-primary/40 data-popup-open:bg-card"
      >
        {current}
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--anchor-width) min-w-56">
        <DropdownMenuItem onClick={() => go("/hq")} className="h-9">
          <Landmark aria-hidden className="size-4" />
          <span className="flex-1">{t("headquarters")}</span>
          {ws.kind === "hq" && <Check aria-hidden className="size-4" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("branches")}</DropdownMenuLabel>
          {branches.map((b) => (
            <DropdownMenuItem key={b.id} onClick={() => go(`/branch/${b.id}`)} className="h-9">
              <Store aria-hidden className="size-4" />
              <span className={cn("flex-1 truncate", !b.isActive && "text-muted-foreground")}>{b.name}</span>
              {!b.isActive && <span className="text-xs text-muted-foreground">{t("paused")}</span>}
              {ws.kind === "branch" && ws.id === b.id && <Check aria-hidden className="size-4" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// 头像里的缩写：中文名取第一个字（通常是姓），拉丁名取前两个单词的首字母。
function initials(name: string) {
  const words = name.trim().split(/\s+/);
  if (/^[\p{Script=Han}]/u.test(name.trim())) return name.trim().slice(0, 1);
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/** 外壳加载中的占位：和真实侧栏同尺寸，避免加载完成时页面跳动。 */
export function StaffNavSkeleton() {
  return (
    <>
      <aside aria-busy className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-3 border-r border-sidebar-border bg-sidebar p-3 lg:flex">
        <Skeleton className="mx-1 my-3 h-6 w-32" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-9 w-full" />
      </aside>
      <header aria-busy className="sticky top-0 flex h-14 items-center gap-2 border-b bg-background px-4 lg:hidden">
        <Skeleton className="size-6" />
        <Skeleton className="h-4 w-32" />
      </header>
    </>
  );
}
