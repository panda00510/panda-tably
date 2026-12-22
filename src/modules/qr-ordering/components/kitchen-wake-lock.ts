// 出单页全屏时保持屏幕常亮（Screen Wake Lock API）。页面切到后台时系统会自动释放，切回来重新申请。
// 只在 https 或 localhost 下可用；不支持或被系统拒绝（省电模式）时返回 false，页面提示去关自动锁屏。
import { useEffect, useState } from "react";

export function useWakeLock(active: boolean): boolean | null {
  const [held, setHeld] = useState<boolean | null>(null);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let lock: WakeLockSentinel | null = null;
    const request = async () => {
      if (document.hidden) return;
      try {
        if (!("wakeLock" in navigator)) throw new Error("unsupported");
        const next = await navigator.wakeLock.request("screen");
        if (stopped) return void next.release();
        lock = next;
        setHeld(true);
      } catch {
        if (!stopped) setHeld(false);
      }
    };
    void request();
    document.addEventListener("visibilitychange", request);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", request);
      void lock?.release();
      setHeld(null);
    };
  }, [active]);
  return held;
}
