// 出单页的新单提示音（D17）。设置存在本机 localStorage（每台设备各一份，默认开）；声音用 Web Audio 合成，不需要音频文件。
// 浏览器的自动播放规则：AudioContext 必须在用户操作（点击 / 按键）里创建或恢复，之前一律是 suspended——
// 所以页面在第一次点击 / 按键时解锁；解锁前来的新单只能静默（页面上提示「点一下页面启用」）。
import { useSyncExternalStore } from "react";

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
    if (ctx.state === "suspended") void ctx.resume();
    return ctx.state === "running" || ctx.state === "suspended"; // resume 是异步的，调用成功即视为已解锁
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
