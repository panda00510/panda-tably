import { afterEach, expect, test, vi } from "vitest";
import { fetchState } from "./guest-ordering";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// 挂起的请求不超时的话，GuestStore 的 polling 一直是 true，页面再也不对账、也不提示断线。
test("a state request that hangs gives up after 8 seconds", async () => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
  let failed: unknown;
  void fetchState("token", "key").catch((e) => (failed = e));
  await vi.advanceTimersByTimeAsync(8000);
  expect(failed).toMatchObject({ name: "TimeoutError" });
});
