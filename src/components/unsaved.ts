"use client";

// 「有没保存的改动就别悄悄丢掉」。设置表单共用：
// - 关页面 / 刷新：beforeunload（浏览器自带的提示）。
// - 点站内链接：在 window 捕获阶段拦下来问一句（Next 的 Link 看到 defaultPrevented 就不跳）。
// - 代码里跳转（⌘K、切换门店、切换语言、退出登录、换一张桌编辑）：调用前先问 confirmLeave()。
// 浏览器后退键拦不住；好在 Next 会保留离开过的页面，退回来草稿还在。
import { useTranslations } from "next-intl";
import { useEffect } from "react";

const holders = new Set<object>();
let message = "";

/** 没有未保存的改动直接放行；有就用系统确认框问一句。 */
export const confirmLeave = () => holders.size === 0 || window.confirm(message);

type LinkLike = { href: string; target: string; download: boolean };
type ClickLike = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean };

/** 这一下点击会不会让当前页面被换掉（新标签页、下载、页内锚点、mailto/tel 都不会）。 */
export function leavesPage(link: LinkLike, current: string, click: ClickLike): boolean {
  if (click.defaultPrevented || click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.download || (link.target !== "" && link.target !== "_self")) return false;
  const from = new URL(current);
  const to = new URL(link.href, from);
  if (to.protocol !== "http:" && to.protocol !== "https:") return false;
  return to.origin !== from.origin || to.pathname !== from.pathname || to.search !== from.search;
}

function onClick(e: MouseEvent) {
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (!(a instanceof HTMLAnchorElement)) return;
  if (!leavesPage({ href: a.href, target: a.target, download: a.hasAttribute("download") }, window.location.href, e)) return;
  if (window.confirm(message)) return;
  e.preventDefault();
  e.stopPropagation();
}
const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();

export function useUnsavedWarning(dirty: boolean) {
  const t = useTranslations("SaveBar");
  useEffect(() => {
    if (!dirty) return;
    const holder = {};
    holders.add(holder);
    message = t("leave");
    // 同一个函数重复添加只算一次，所以两个表单同时有改动也只问一遍。
    window.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      holders.delete(holder);
      if (holders.size > 0) return;
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [dirty, t]);
}

/** 保存时有错：等这次渲染把 aria-invalid 标上去，再把焦点放到第一个出错的地方。 */
export function focusFirstInvalid(root: ParentNode | null | undefined) {
  requestAnimationFrame(() => {
    const el = root?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]');
    el?.focus();
    el?.scrollIntoView({ block: "center" });
  });
}
