"use client";

import { useCallback, useEffect, useState } from "react";

/** 轮询间隔。ARCHITECTURE 第 2 节：3–5 秒，够用且零基础设施。 */
export const POLL_MS = 4000;
/** 一个请求（或一个操作）挂这么久就按断线算：挂起的请求自己永远不会报错。 */
export const POLL_TIMEOUT_MS = 8000;

/** offline = 连不上或超时；expired = 登录失效（401 / 403），重试没用，得重新登录。 */
export type PollProblem = "offline" | "expired";

/** 发一次轮询请求并归类结果。 */
export async function pollOnce<T>(url: string): Promise<{ ok: true; data: T } | { ok: false; problem: PollProblem }> {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) return { ok: false, problem: "expired" };
    if (!res.ok) return { ok: false, problem: "offline" };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, problem: "offline" };
  }
}

/** 一个页面上轮询和操作之间的账（和 React 无关，可单测）。 */
export class PollGate {
  /** 进行中的操作数。 */
  inflight = 0;
  private epoch = 0; // 每次操作开始 / 结束都加一：轮询发出时记下它，回来时不一致就丢弃
  private pending: object | null = null; // 还没回来的那次轮询
  private again: (() => Promise<void>) | null = null; // 重发最近一次轮询

  constructor(private readonly report: (problem: PollProblem | null) => void) {}

  async poll<T>(url: string, apply: (data: T) => void) {
    // 上一拍没回来就跳过：叠着发的话，迟到的旧数据会盖掉新的。
    if (this.pending || this.inflight > 0) return;
    this.again = () => this.poll(url, apply);
    const mine = (this.pending = {});
    const sent = this.epoch;
    const r = await pollOnce<T>(url);
    if (this.pending !== mine) return; // 期间 stop() 过：这次的结果不要了
    this.pending = null;
    this.report(r.ok ? null : r.problem);
    if (r.ok && this.inflight === 0 && this.epoch === sent) apply(r.data);
  }

  /** 页面卸载或换了地址：丢掉还没回来的那次，下一次可以马上发。 */
  stop() {
    this.pending = null;
    this.again = null;
  }

  /** 别处已经换了更新的数据：之前发出的轮询结果作废。 */
  invalidate() {
    this.epoch++;
  }

  /** 执行一个操作，期间轮询暂停（最多 POLL_TIMEOUT_MS）。抛错返回 null。 */
  async act<R>(call: () => Promise<R>): Promise<R | null> {
    this.inflight++;
    this.epoch++;
    // 挂住的操作不能一直停着轮询（厨房会收不到新单）：到时间报断线、放开轮询，结果照样等着。
    let released = false;
    const slow = setTimeout(() => {
      released = true;
      this.inflight--;
      this.report("offline");
    }, POLL_TIMEOUT_MS);
    const result = await call().catch(() => null);
    clearTimeout(slow);
    if (!released) this.inflight--;
    this.epoch++;
    // 挂过的操作回来了：调用方可能退回操作前的旧画面，马上再对一次账。
    if (released && this.again) {
      this.pending = null;
      void this.again();
    }
    return result;
  }
}

/**
 * 员工页面的轮询：挂上就对一次，之后每 intervalMs（默认 4 秒）一次；标签页在后台时暂停，切回来立刻补一次。
 * apply 要稳定（useCallback 或 setState），否则每次渲染都重新开始轮询。
 */
export function usePoll<T>(url: string, apply: (data: T) => void, intervalMs = POLL_MS) {
  const [problem, setProblem] = useState<PollProblem | null>(null);
  const [gate] = useState(() => new PollGate(setProblem));
  const poll = useCallback(() => gate.poll(url, apply), [gate, url, apply]);

  useEffect(() => {
    const tick = () => void (document.hidden || poll());
    tick(); // 页面被切回前台（保活的页面重新挂载）时马上对一次
    const timer = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      gate.stop();
    };
  }, [gate, poll, intervalMs]);

  return { problem, gate, poll };
}
