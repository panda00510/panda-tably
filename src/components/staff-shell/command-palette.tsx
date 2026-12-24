"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ArrowRight, Landmark, Search, Store, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { confirmLeave } from "@/components/unsaved";
import { useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { matchesQuery } from "./nav";
import type { NavBranch } from "./staff-nav";

export type CommandEntry = {
  id: string;
  label: string;
  sublabel?: string;
  /** 中英文搜索词（名字之外）。 */
  keywords?: string;
  /** 不在侧栏里的页面：不打字时不列。 */
  extra?: boolean;
  href: string;
  icon: LucideIcon;
};

/**
 * 员工后台全局快捷跳转面板（⌘K / Ctrl+K）：键盘上下选择；打字可按中英文搜到能打开的任何页面和门店。
 */
export function CommandPalette({
  open,
  onOpenChange,
  entries,
  otherEntries,
  branches,
  canSwitchWorkspace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前工作区的页面。 */
  entries: CommandEntry[];
  /** 其他工作区的页面：打了字才列。 */
  otherEntries: CommandEntry[];
  branches: NavBranch[];
  canSwitchWorkspace: boolean;
}) {
  const t = useTranslations("StaffShell");
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  const workspaces = useMemo<CommandEntry[]>(() => {
    if (!canSwitchWorkspace) return [];
    return [
      { id: "ws-hq", label: t("headquarters"), sublabel: t("brandWide"), keywords: "hq headquarters 总部", href: "/hq", icon: Landmark },
      ...branches.map((b) => ({ id: `ws-b-${b.id}`, label: b.name, sublabel: b.isActive ? t("branch") : t("paused"), keywords: b.allNames, href: `/branch/${b.id}`, icon: Store })),
    ];
  }, [branches, canSwitchWorkspace, t]);

  // ponytail: 每次按键线性扫一遍，几十家门店也只有几百条。
  const q = query.trim();
  const filtered = q
    ? [...entries, ...workspaces, ...otherEntries].filter((i) => matchesQuery(q, i.label, i.sublabel, i.keywords)).slice(0, 30)
    : [...entries.filter((i) => !i.extra), ...workspaces];

  const safeIndex = filtered.length === 0 ? 0 : Math.min(index, filtered.length - 1);

  const choose = (href: string) => {
    onOpenChange(false);
    if (!confirmLeave()) return;
    setQuery("");
    router.push(href);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-foreground/30 backdrop-blur-xs animate-in fade-in" />
        <Dialog.Popup
          aria-label={t("quickJump")}
          initialFocus={inputRef}
          className="fixed inset-x-4 top-[12vh] z-50 mx-auto max-w-lg overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-lg outline-none animate-in zoom-in-95"
        >
          <div className="flex items-center gap-2.5 border-b px-4">
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
                } else if (e.key === "Enter" && filtered[safeIndex]) {
                  e.preventDefault();
                  choose(filtered[safeIndex]!.href);
                }
              }}
              placeholder={t("quickJump")}
              className="h-12 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            <kbd className="hidden rounded-md border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
              ESC
            </kbd>
          </div>

          <ul className="max-h-72 overflow-y-auto p-2">
            {filtered.length === 0 ? (
              <li className="px-3 py-8 text-center text-sm text-muted-foreground">{t("quickJumpEmpty")}</li>
            ) : (
              filtered.map((item, i) => {
                const active = i === safeIndex;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onMouseEnter={() => setIndex(i)}
                      onClick={() => choose(item.href)}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors outline-none",
                        active ? "bg-brand-soft text-brand" : "text-foreground hover:bg-muted/60",
                      )}
                    >
                      <item.icon aria-hidden className={cn("size-4 shrink-0", active ? "text-brand" : "text-muted-foreground")} />
                      <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                      {item.sublabel && <span className="shrink-0 text-xs text-muted-foreground">{item.sublabel}</span>}
                      {active && <ArrowRight aria-hidden className="size-3.5 shrink-0" />}
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className="border-t bg-muted/35 px-4 py-2 text-[11px] text-muted-foreground">
            {t("quickJumpHint")}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
