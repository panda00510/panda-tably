"use client";

import { ArrowRight, Landmark, Search, Store, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { NavBranch } from "./staff-nav";

export type CommandEntry = {
  id: string;
  label: string;
  sublabel?: string;
  href: string;
  icon: LucideIcon;
};

/**
 * 员工后台全局快捷跳转面板（⌘K / Ctrl+K）：支持键盘上下选择与模糊过滤当前页面和全部门店。
 */
export function CommandPalette({
  open,
  onOpenChange,
  entries,
  branches,
  canSwitchWorkspace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: CommandEntry[];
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
      } else if (e.key === "Escape" && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  const allItems = useMemo<CommandEntry[]>(() => {
    const list = [...entries];
    if (canSwitchWorkspace) {
      list.push({ id: "ws-hq", label: t("headquarters"), sublabel: t("brandWide"), href: "/hq", icon: Landmark });
      for (const b of branches) {
        list.push({
          id: `ws-b-${b.id}`,
          label: b.name,
          sublabel: b.isActive ? t("branch") : t("paused"),
          href: `/branch/${b.id}`,
          icon: Store,
        });
      }
    }
    return list;
  }, [entries, branches, canSwitchWorkspace, t]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) => item.label.toLowerCase().includes(q) || item.sublabel?.toLowerCase().includes(q),
    );
  }, [allItems, query]);

  const safeIndex = filtered.length === 0 ? 0 : Math.min(index, filtered.length - 1);

  if (!open) return null;

  const choose = (href: string) => {
    onOpenChange(false);
    setQuery("");
    router.push(href);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("quickJump")}
      className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/30 p-4 pt-[12vh] backdrop-blur-xs animate-in fade-in duration-150"
      onClick={() => onOpenChange(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-lg animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b px-4">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            autoFocus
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
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors outline-none",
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
      </div>
    </div>
  );
}
