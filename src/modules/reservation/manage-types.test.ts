import { describe, expect, test } from "vitest";
import { applyStart, applyStatus, applyTable, isLate, isOpen, LATE_AFTER_MINUTES, type ReservationView } from "./manage-types";

const MIN = 60_000;
const row = (id: number, startAt: number, status: ReservationView["status"] = "confirmed"): ReservationView => ({
  id,
  guestName: `Guest ${id}`,
  phone: "+6591234567",
  partySize: 2,
  startAt,
  endAt: startAt + 60 * MIN,
  status,
  locale: "en",
  note: null,
  table: { id: 1, code: "T1" },
});

describe("optimistic updates", () => {
  const rows = [row(1, 1000 * MIN), row(2, 1100 * MIN)];

  test("status and table patches touch only the target row and never mutate the input", () => {
    const seated = applyStatus(rows, 2, "seated");
    expect(seated.map((r) => r.status)).toEqual(["confirmed", "seated"]);
    expect(rows[1]!.status).toBe("confirmed");
    expect(applyTable(rows, 1, { id: 9, code: "T9" })[0]!.table).toEqual({ id: 9, code: "T9" });
    expect(applyStatus(rows, 99, "cancelled")).toEqual(rows); // 找不到：原样
  });

  test("a new start keeps the dining length and re-sorts the list", () => {
    const moved = applyStart(rows, 1, 1200 * MIN);
    expect(moved.map((r) => r.id)).toEqual([2, 1]);
    expect(moved[1]).toMatchObject({ startAt: 1200 * MIN, endAt: 1260 * MIN });
  });
});

describe("late / open", () => {
  test("late only after the grace period and only while still confirmed", () => {
    const r = row(1, 1000 * MIN);
    expect(isLate(r, r.startAt + (LATE_AFTER_MINUTES - 1) * MIN)).toBe(false);
    expect(isLate(r, r.startAt + LATE_AFTER_MINUTES * MIN)).toBe(true);
    expect(isLate({ ...r, status: "seated" }, r.startAt + 999 * MIN)).toBe(false);
    expect(isOpen(r)).toBe(true);
    expect(isOpen({ status: "no_show" })).toBe(false);
  });
});
