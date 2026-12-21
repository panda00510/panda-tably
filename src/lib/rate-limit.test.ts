import { describe, expect, test } from "vitest";
import { createRateLimiter } from "./rate-limit";

describe("createRateLimiter", () => {
  test("allows `limit` hits per window, then rejects with the time left, then resets", () => {
    const hit = createRateLimiter({ limit: 2, windowMs: 1000 });
    expect(hit("a", 0)).toEqual({ ok: true });
    expect(hit("a", 100)).toEqual({ ok: true });
    expect(hit("a", 200)).toEqual({ ok: false, retryAfterMs: 800 });
    expect(hit("b", 200)).toEqual({ ok: true }); // 别的 key 互不影响
    expect(hit("a", 1000)).toEqual({ ok: true }); // 窗口过了重新计数
  });

  test("a full table sweeps expired keys instead of growing forever", () => {
    const hit = createRateLimiter({ limit: 1, windowMs: 10, maxKeys: 2 });
    hit("a", 0);
    hit("b", 0);
    expect(hit("c", 100)).toEqual({ ok: true });
    expect(hit("a", 100)).toEqual({ ok: true }); // a 已被清扫，重新计数
  });
});
