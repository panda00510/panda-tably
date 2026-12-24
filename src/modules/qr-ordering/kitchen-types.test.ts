import { describe, expect, test, vi } from "vitest";
import { isRepeatTap, settleAction, takeNewTickets, type KitchenState, type KitchenTicket } from "./kitchen-types";
import { parseSoundPref } from "@/lib/alert-sound";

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

describe("double taps on the kitchen screen", () => {
  const first = { at: 100, x: 200, y: 300, detail: 1 }; // 页面刚打开时的第一下
  test("the first tap always counts; only a quick second tap on the same spot is ignored", () => {
    expect(isRepeatTap(null, first)).toBe(false);
    expect(isRepeatTap(first, { ...first, at: 250, x: 205, detail: 2 })).toBe(true);
    expect(isRepeatTap(first, { ...first, at: 250, y: 360 })).toBe(false); // 另一道菜
    expect(isRepeatTap(first, { ...first, at: 600 })).toBe(false);
    expect(isRepeatTap(first, { ...first, at: 250, x: 0, y: 0, detail: 0 })).toBe(false); // 键盘
  });
});

describe("after a kitchen action", () => {
  test("a failed one only puts the list back: the old server time must not reset the clock", () => {
    const before: KitchenState = { now: 1, open: [], served: [] };
    const receive = vi.fn();
    const restore = vi.fn();
    settleAction(null, before, receive, restore);
    expect(receive).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledWith(before);

    const state: KitchenState = { now: 2, open: [], served: [] };
    settleAction({ ok: false, reason: "cancelled", state }, before, receive, restore);
    expect(receive).toHaveBeenCalledWith(state);
    expect(restore).toHaveBeenCalledTimes(1);
  });
});
