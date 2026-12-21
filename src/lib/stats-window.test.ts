import { describe, expect, test } from "vitest";
import { windowFor } from "./stats-window";

describe("windowFor", () => {
  test("a Singapore day is [16:00Z the day before, 16:00Z)", () => {
    const w = windowFor(1, "Asia/Singapore", "2026-12-17", "2026-12-17");
    expect(w.from.toISOString()).toBe("2026-12-16T16:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-12-17T16:00:00.000Z");
  });

  test("the same calendar range is a different instant window in each time zone", () => {
    const sg = windowFor(1, "Asia/Singapore", "2026-12-10", "2026-12-16");
    const tokyo = windowFor(2, "Asia/Tokyo", "2026-12-10", "2026-12-16");
    expect(sg.from.getTime() - tokyo.from.getTime()).toBe(3_600_000); // 新加坡比东京晚 1 小时过午夜
    expect(tokyo.to.getTime() - tokyo.from.getTime()).toBe(7 * 86_400_000);
  });

  test("daylight saving: a New York range across the spring-forward day is one hour short", () => {
    const w = windowFor(3, "America/New_York", "2026-03-08", "2026-03-08");
    expect(w.to.getTime() - w.from.getTime()).toBe(23 * 3_600_000);
  });
});
