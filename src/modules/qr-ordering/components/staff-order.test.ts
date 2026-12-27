import { afterEach, describe, expect, test, vi } from "vitest";
import { readStaffOrderDraft, settleStaffOrder, writeStaffOrderDraft, type StaffOrderDraft } from "./staff-order";

const SESSION = 987_654;
const sampleDraft = (): StaffOrderDraft => ({
  picks: [{ id: "p1", itemId: 10, options: {}, quantity: 2 }],
  key: "staff-order-key-1",
  locked: true,
});

afterEach(() => {
  writeStaffOrderDraft(SESSION, null);
});

describe("settleStaffOrder", () => {
  test("when unmounted mid-send and order succeeds: clears draft and toasts, but does not call onSent to hijack another panel", () => {
    const draft = sampleDraft();
    writeStaffOrderDraft(SESSION, draft);
    const cb = {
      setDraft: vi.fn(),
      onSent: vi.fn(),
      onToastSent: vi.fn(),
      onUnavailable: vi.fn(),
      onToastFail: vi.fn(),
      nextKey: () => "next-key",
    };

    settleStaffOrder(SESSION, draft, { ok: true, seq: 1, replayed: false }, false, cb);

    expect(readStaffOrderDraft(SESSION)).toBeUndefined();
    expect(cb.onToastSent).toHaveBeenCalledTimes(1);
    expect(cb.onSent).not.toHaveBeenCalled();
    expect(cb.setDraft).not.toHaveBeenCalled();
  });

  test("when unmounted mid-send and items are unavailable: unlocks stored draft and toasts without updating unmounted UI", () => {
    const draft = sampleDraft();
    writeStaffOrderDraft(SESSION, draft);
    const cb = {
      setDraft: vi.fn(),
      onSent: vi.fn(),
      onToastSent: vi.fn(),
      onUnavailable: vi.fn(),
      onToastFail: vi.fn(),
      nextKey: () => "next-key",
    };

    settleStaffOrder(SESSION, draft, { ok: false, reason: "unavailable", bad: [{ index: 0, why: "soldOut" }] }, false, cb);

    expect(readStaffOrderDraft(SESSION)).toMatchObject({ locked: false, key: "staff-order-key-1" });
    expect(cb.onToastFail).toHaveBeenCalledWith("unavailable");
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    expect(cb.setDraft).not.toHaveBeenCalled();
  });

  test("when still mounted and order succeeds: clears draft, toasts and navigates via onSent", () => {
    const draft = sampleDraft();
    writeStaffOrderDraft(SESSION, draft);
    const cb = {
      setDraft: vi.fn(),
      onSent: vi.fn(),
      onToastSent: vi.fn(),
      onUnavailable: vi.fn(),
      onToastFail: vi.fn(),
      nextKey: () => "next-key",
    };

    settleStaffOrder(SESSION, draft, { ok: true, seq: 1, replayed: false }, true, cb);

    expect(readStaffOrderDraft(SESSION)).toBeUndefined();
    expect(cb.onToastSent).toHaveBeenCalledTimes(1);
    expect(cb.onSent).toHaveBeenCalledTimes(1);
    expect(cb.setDraft).toHaveBeenCalledWith({ picks: [], key: "next-key" });
  });
});
