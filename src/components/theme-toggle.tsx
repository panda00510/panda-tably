"use client";

import { Moon, Sun } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "panda-tably-theme";
const THEME_EVENT = "panda-tably-theme-change";

export type ResolvedTheme = "light" | "dark";

function readTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      const next = e.newValue === "dark" || (e.newValue !== "light" && mq.matches);
      document.documentElement.classList.toggle("dark", next);
      cb();
    }
  };
  const onMedia = (e: MediaQueryListEvent) => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved !== "light" && saved !== "dark") {
        document.documentElement.classList.toggle("dark", e.matches);
        cb();
      }
    } catch {
      // 隐私模式下忽略 localStorage 访问失败
    }
  };
  window.addEventListener(THEME_EVENT, cb);
  window.addEventListener("storage", onStorage);
  mq.addEventListener("change", onMedia);
  return () => {
    window.removeEventListener(THEME_EVENT, cb);
    window.removeEventListener("storage", onStorage);
    mq.removeEventListener("change", onMedia);
  };
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, readTheme, () => "light");
}

function setTheme(next: ResolvedTheme) {
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // 隐私模式下忽略存储异常
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}

/**
 * 一键日/夜模式切换按钮。首次打开尊重系统偏好，手动切换后写入 localStorage 并在多标签页同步。
 * touch：食客移动端使用，触控目标做到 44px。
 */
export function ThemeToggle({ className, touch, showLabel }: { className?: string; touch?: boolean; showLabel?: boolean }) {
  const t = useTranslations("ThemeToggle");
  const theme = useResolvedTheme();
  const isDark = theme === "dark";
  const label = isDark ? t("switchToLight") : t("switchToDark");

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-input bg-card/85 text-sm font-medium text-foreground shadow-xs transition-all duration-150 outline-none select-none hover:border-primary/35 hover:bg-muted active:scale-95 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        showLabel ? (touch ? "h-11 px-3.5" : "h-9 px-3") : touch ? "size-11" : "size-9",
        className,
      )}
    >
      {isDark ? (
        <Sun aria-hidden className="size-4 text-status-dining" />
      ) : (
        <Moon aria-hidden className="size-4 text-muted-foreground" />
      )}
      {showLabel && <span>{isDark ? t("light") : t("dark")}</span>}
    </button>
  );
}
