import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POLL_TIMEOUT_MS, PollGate, pollOnce } from "./use-poll";

beforeEach(() => {
  vi.useFakeTimers();
  // AbortSignal.timeout 用的是运行时内部的计时器，假时钟管不到：换成走 setTimeout 的等价物。
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
    return controller.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 不自己返回的请求：测试决定什么时候回；超时信号到了就按浏览器的做法抛错。 */
function hangingFetch() {
  const calls: ((body: unknown, status?: number) => void)[] = [];
  const fetch = vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        calls.push((body, status = 200) => resolve(Response.json(body, { status })));
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return { fetch, calls };
}

function gate() {
  const report = vi.fn();
  return { gate: new PollGate(report), report, apply: vi.fn() };
}

describe("pollOnce", () => {
  test("a request that hangs counts as offline after 8 seconds", async () => {
    hangingFetch();
    let result: unknown;
    void pollOnce("/x").then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(POLL_TIMEOUT_MS).toBe(8000);
    expect(result).toEqual({ ok: false, problem: "offline" });
  });

  test("401 and 403 mean the sign-in is gone; other failures mean offline", async () => {
    for (const [status, problem] of [[401, "expired"], [403, "expired"], [500, "offline"]] as const) {
      vi.stubGlobal("fetch", async () => Response.json({}, { status }));
      expect(await pollOnce("/x")).toEqual({ ok: false, problem });
    }
    vi.stubGlobal("fetch", async () => new Response("<html>"));
    expect(await pollOnce("/x")).toEqual({ ok: false, problem: "offline" });
    vi.stubGlobal("fetch", async () => Response.json({ n: 1 }));
    expect(await pollOnce("/x")).toEqual({ ok: true, data: { n: 1 } });
  });
});

describe("PollGate", () => {
  test("skips a tick while the previous poll has not come back", async () => {
    const { fetch, calls } = hangingFetch();
    const { gate: g, apply } = gate();
    const first = g.poll("/x", apply);
    await g.poll("/x", apply);
    expect(fetch).toHaveBeenCalledTimes(1);
    calls[0]!({ n: 1 });
    await first;
    expect(apply).toHaveBeenCalledWith({ n: 1 });
    void g.poll("/x", apply);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("drops a result that was requested before an action, or before invalidate()", async () => {
    const { calls } = hangingFetch();
    const { gate: g, apply } = gate();
    const first = g.poll("/x", apply);
    await g.act(async () => "done");
    calls[0]!({ n: 1 });
    await first;
    const second = g.poll("/x", apply);
    g.invalidate();
    calls[1]!({ n: 2 });
    await second;
    expect(apply).not.toHaveBeenCalled();
  });

  test("an action that hangs shows offline after 8 seconds and polling resumes; its return discards older polls", async () => {
    const { fetch, calls } = hangingFetch();
    const { gate: g, report, apply } = gate();
    let finish!: (v: string) => void;
    const action = g.act(() => new Promise<string>((resolve) => (finish = resolve)));
    await g.poll("/x", apply);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS);
    expect(report).toHaveBeenCalledWith("offline");

    const during = g.poll("/x", apply);
    calls[0]!({ n: 1 });
    await during;
    expect(apply).toHaveBeenCalledWith({ n: 1 }); // 挂着的时候厨房照样收得到新单

    const early = g.poll("/x", apply);
    finish("late");
    expect(await action).toBe("late");
    expect(fetch).toHaveBeenCalledTimes(3); // 回来后马上再对一次账
    calls[1]!({ n: 2 });
    calls[2]!({ n: 3 });
    await early;
    await vi.advanceTimersByTimeAsync(0);
    expect(apply.mock.calls).toEqual([[{ n: 1 }], [{ n: 3 }]]);
    expect(g.inflight).toBe(0);
  });

  test("a slow action is counted down once: another one still in flight keeps polling paused", async () => {
    const { fetch } = hangingFetch();
    const { gate: g, apply } = gate();
    let finish!: () => void;
    const slow = g.act(() => new Promise<void>((resolve) => (finish = resolve)));
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS);
    void g.act(() => new Promise<void>(() => {}));
    finish();
    await slow;
    expect(g.inflight).toBe(1);
    await g.poll("/x", apply);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("an action that answers in time says nothing; one that throws returns null", async () => {
    const { gate: g, report } = gate();
    expect(await g.act(async () => 1)).toBe(1);
    expect(await g.act(() => Promise.reject(new Error("net")))).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS * 2);
    expect(report).not.toHaveBeenCalled();
  });

  test("after stop() the old result is ignored and the next poll goes out at once", async () => {
    const { fetch, calls } = hangingFetch();
    const { gate: g, report, apply } = gate();
    const first = g.poll("/old", apply);
    g.stop();
    void g.poll("/new", apply);
    expect(fetch).toHaveBeenCalledTimes(2);
    calls[0]!({ n: 1 });
    await first;
    expect(apply).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
