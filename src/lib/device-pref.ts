// 每台设备各自记住的界面选择（看板用列表还是平面图、出单页是否全屏），存 localStorage。
// 读不到或存不进（隐私模式）时只在本次页面里记住。服务端渲染一律是 null（= 默认），水合后换成本机的值。
import { useCallback, useSyncExternalStore } from "react";

const EVENT = "panda-tably:pref";
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return memory.get(key) ?? localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
};

export function useDevicePref(key: string): [string | null, (value: string) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  // setter 必须稳定：放进 useEffect 依赖后如果每次渲染都变，监听会在事件派发途中被换掉（出单页按 Esc 退不出全屏就是这样）。
  const set = useCallback(
    (next: string) => {
      memory.set(key, next);
      try {
        localStorage.setItem(key, next);
      } catch {
        /* 存不进去：memory 里还记着 */
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
