import { describe, expect, test } from "vitest";
import { niceTicks } from "./trend-chart";

describe("niceTicks", () => {
  test("money: round steps, the top covers the max", () => {
    expect(niceTicks(1234, false)).toEqual([0, 500, 1000, 1500]);
    expect(niceTicks(87, false)).toEqual([0, 25, 50, 75, 100]);
  });
  test("counts: integer steps only, never a fractional tick", () => {
    expect(niceTicks(3, true)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(0, true)).toEqual([0, 1]);
    for (const max of [1, 2, 7, 13, 99, 101]) expect(niceTicks(max, true).every(Number.isInteger)).toBe(true);
  });
  test("always reaches the max", () => {
    for (const max of [0.5, 9.99, 42, 1234.5, 98_765]) {
      const t = niceTicks(max, false);
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(max);
    }
  });
});
