import { describe, expect, test } from "vitest";
import { calendarDay, isLunch, newIdempotencyKey, stripDates, STRIP_DAYS } from "./booking-dates";

describe("stripDates", () => {
  test("starts today, clamps to the booking window and to the strip length", () => {
    expect(stripDates("2026-12-30", 3)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(stripDates("2026-12-16", 0)).toEqual(["2026-12-16"]);
    expect(stripDates("2026-12-16", 365)).toHaveLength(STRIP_DAYS);
  });
});

test("calendarDay formats as the same calendar day in UTC regardless of the viewer's zone", () => {
  const d = calendarDay("2026-12-18");
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en", { timeZone: "UTC", ...o }).format(d);
  expect([f({ weekday: "short" }), f({ day: "numeric" })]).toEqual(["Fri", "18"]);
});

test("idempotency keys are valid for createReservation and unique", () => {
  const a = newIdempotencyKey();
  expect(a).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
  expect(newIdempotencyKey()).not.toBe(a);
});

test("lunch vs dinner split puts post-midnight slots with dinner", () => {
  expect([isLunch(11 * 60 + 30), isLunch(16 * 60), isLunch(18 * 60), isLunch(30)]).toEqual([true, false, false, false]);
});
