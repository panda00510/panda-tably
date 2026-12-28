"use client";

import { Moon, Sun } from "lucide-react";
import { useTranslations } from "next-intl";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { applySavedTheme, THEME_STORAGE_KEY, THEME_INIT_SCRIPT } from "./theme";

const THEME_EVENT = "panda-tably-theme-change";

export type ResolvedTheme = "light" | "dark";

function readTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    applySavedTheme(THEME_STORAGE_KEY);
    cb();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) apply();
  };
  window.addEventListener(THEME_EVENT, cb);
  window.addEventListener("storage", onStorage);
  mq.addEventListener("change", apply);
  return () => {
    window.removeEventListener(THEME_EVENT, cb);
    window.removeEventListener("storage", onStorage);
    mq.removeEventListener("change", apply);
  };
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, readTheme, () => "light");
}

function setTheme(next: ResolvedTheme) {
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // 隐私模式下忽略存储异常
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}

/**
 * 首屏主题脚本，放在根布局的 <head> 里。服务端出的是可执行脚本；浏览器端重新渲染（换语种）时它本来就不会执行，
 * 标成 text/plain，React 才不会报 "Encountered a script tag"（写法见 Next 文档 preventing-flash-before-hydration）。
 */
export function ThemeScript() {
  return <script type={typeof window === "undefined" ? undefined : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />;
}

/**
 * 挂在根布局里。换语种时根布局整个重建，<html> 上的 dark 类会丢，而客户端渲染不会再执行内联脚本，这里补挂。
 * 用 layout effect：在浏览器绘制前加回去，不闪白。
 */
export function ThemeKeeper() {
  useLayoutEffect(() => applySavedTheme(THEME_STORAGE_KEY), []);
  return null;
}

/**
 * 一键日/夜模式切换按钮。首次打开尊重系统偏好，手动切换后写入 localStorage 并在多标签页同步。
 */
export function ThemeToggle({ className, showLabel }: { className?: string; showLabel?: boolean }) {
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
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-input bg-card/85 text-sm font-medium text-foreground shadow-xs transition-all outline-none select-none hover:border-primary/35 hover:bg-muted active:scale-95 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        showLabel ? "h-11 px-3.5" : "size-11",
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
