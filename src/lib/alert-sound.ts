// 现场页的提示音：出单页的新单（D17）、桌态看板的客人请求（D31）。两处共用同一个开关，存本机 localStorage（默认开）；
// 声音用 Web Audio 合成，不需要音频文件。
// 浏览器的自动播放规则：AudioContext 必须在用户操作（点击 / 按键）里创建或恢复，之前一律是 suspended——
// 所以页面在第一次点击 / 按键时解锁；解锁前来的新单只能静默（页面上提示「点一下页面启用」）。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const STORAGE_KEY = "panda-tably:kitchen-sound";
const EVENT = "kitchen-sound-change";

/** 「关」存成 "off"，其余（没存过、读不到）都是开：默认开。 */
export const parseSoundPref = (raw: string | null): boolean => raw !== "off";

function read(): boolean {
  try {
    return parseSoundPref(localStorage.getItem(STORAGE_KEY));
  } catch {
    return true; // 隐私模式等读不到 localStorage：按默认开
  }
}

export function setSoundPref(on: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch {
    /* 存不进去也不影响本次页面里的开关 */
  }
  window.dispatchEvent(new Event(EVENT));
}

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb); // 同一台设备的另一个标签页改了
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

/** 本机的提示音开关。服务端渲染时按默认（开）出，客户端水合后换成本机的值。 */
export const useSoundPref = () => useSyncExternalStore(subscribe, read, () => true);

let ctx: AudioContext | null = null;

/** 必须在用户操作的事件处理里调用。返回是否已经可以出声。 */
export function unlockAudio(): boolean {
  try {
    if (!ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      ctx = new Ctor();
    }
    // 不只看 "suspended"：iOS Safari 切后台、锁屏、来电话之后是 "interrupted"。
    if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
    return ctx.state !== "closed"; // resume 是异步的，调用成功即视为已解锁
  } catch {
    return false;
  }
}

/** 响两声「叮」。还没解锁（或不支持）返回 false，什么也不播。 */
export function playDing(): boolean {
  if (!ctx || ctx.state !== "running") return false;
  const t0 = ctx.currentTime;
  for (const [i, freq] of [880, 1318.5].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = t0 + i * 0.16;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.55);
  }
  return true;
}

/**
 * 页面上用提示音需要的全部东西。
 * ring：开着开关才响（还没解锁时静默）；ready = 已经解锁（页面可以提示「点一下启用」）；toggle：开关，顺便解锁。
 */
export function useChime() {
  const on = useSoundPref();
  const [ready, setReady] = useState(false);
  const onRef = useRef(on);
  useEffect(() => {
    onRef.current = on;
  }, [on]);
  // 浏览器要求先有用户操作才允许出声：点击 / 按键时解锁（或页面上点开关）。
  // 不能只听第一次：iOS 会把已经解锁的声音停掉，之后的点击和切回页面都要能接回来。
  // 监听 click 而不是 pointerdown：解锁后「点一下页面启用」那行提示会消失、下面的内容整体上移，
  // 如果在按下的瞬间就移走，第一下点「已出」会落空（按下和抬起不在同一个按钮上，点击丢失）。
  useEffect(() => {
    const unlock = () => {
      if (unlockAudio()) setReady(true);
    };
    // 切回页面时先试着接回来（平板放在厨房里可能很久没人碰）；还没点过（ctx 为空）就不动。
    const back = () => !document.hidden && ctx && unlockAudio();
    window.addEventListener("click", unlock);
    window.addEventListener("keydown", unlock);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  const ring = useCallback(() => {
    if (onRef.current) playDing();
  }, []);
  const toggle = () => {
    // 点开关本身就是用户操作：顺便解锁声音，开的时候响一声让人确认听得到。
    const next = !on;
    setSoundPref(next);
    if (unlockAudio()) setReady(true);
    if (next) setTimeout(playDing, 150); // 等 resume 生效
  };
  return { on, ready, ring, toggle };
}
