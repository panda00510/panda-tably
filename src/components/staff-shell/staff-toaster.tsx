"use client";

import { useSyncExternalStore } from "react";
import { Toaster } from "@/components/ui/sonner";

const WIDE = "(min-width: 64rem)"; // lg：左侧栏出现的宽度

const subscribe = (cb: () => void) => {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/**
 * 员工端的操作提示。有左侧栏时放左下角（盖住的是账号区）：右下角是面板的付款、发送按钮，顶部是「叫服务员」提醒条，都不能挡。
 * 更窄时放顶部，避开面板底部的按钮和底部导航。
 */
export function StaffToaster() {
  const wide = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
  return wide ? <Toaster position="bottom-left" /> : <Toaster position="top-center" offset={64} mobileOffset={{ top: 64 }} />;
}
