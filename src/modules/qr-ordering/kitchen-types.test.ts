import { describe, expect, test } from "vitest";
import { takeNewTickets, type KitchenState, type KitchenTicket } from "./kitchen-types";
import { parseSoundPref } from "./components/kitchen-sound";

const ticket = (id: number): KitchenTicket => ({ id, seq: id, tableId: 1, tableCode: "A1", createdAt: id, servedAt: null, lines: [] });
const state = (open: number[], served: number[] = []): KitchenState => ({ now: 0, open: open.map(ticket), served: served.map(ticket) });

describe("takeNewTickets (new-ticket sound, D17)", () => {
  test("only tickets that were not on the page at load count as new", () => {
    const seen = new Set<number>();
    takeNewTickets(seen, state([1, 2], [3])); // 页面加载时的状态：全部算「已有」
    expect(takeNewTickets(seen, state([1, 2, 4], [3])).map((t) => t.id)).toEqual([4]);
  });

  test("the same ticket is announced once, even if polled again", () => {
    const seen = new Set<number>([1]);
    expect(takeNewTickets(seen, state([1, 2])).map((t) => t.id)).toEqual([2]);
    expect(takeNewTickets(seen, state([1, 2]))).toEqual([]);
  });

  test("a served ticket brought back by undo is not new", () => {
    const seen = new Set<number>();
    takeNewTickets(seen, state([1], [2]));
    expect(takeNewTickets(seen, state([1, 2]))).toEqual([]);
  });

  test("a ticket that shows up already served (served between polls) is remembered, not announced later", () => {
    const seen = new Set<number>();
    takeNewTickets(seen, state([]));
    expect(takeNewTickets(seen, state([], [5]))).toEqual([]);
    expect(takeNewTickets(seen, state([5]))).toEqual([]);
  });
});

describe("sound preference", () => {
  test("on by default; only an explicit off turns it off", () => {
    expect(parseSoundPref(null)).toBe(true);
    expect(parseSoundPref("on")).toBe(true);
    expect(parseSoundPref("garbage")).toBe(true);
    expect(parseSoundPref("off")).toBe(false);
  });
});
