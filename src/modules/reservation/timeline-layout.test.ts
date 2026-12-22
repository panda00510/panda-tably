import { describe, expect, test } from "vitest";
import type { ReservationView } from "./manage-types";
import { busySpans, gapStarts, gapStep, slotTimes, timelineRange, type Timeline } from "./timeline-layout";

const at = (hhmm: string, offset = "+08:00") => Date.parse(`2026-12-18T${hhmm}:00${offset}`);
const data = (over: Partial<Timeline> = {}): Timeline => ({
  open: [{ start: at("11:00"), end: at("14:00") }],
  slotMinutes: 15,
  durationMinutes: 60,
  turnoverMinutes: 10,
  areas: [],
  tables: [],
  sessions: [],
  ...over,
});
const booking = (id: number, start: string, end: string, over: Partial<ReservationView> = {}): ReservationView => ({
  id,
  guestName: "A",
  phone: "+6591234567",
  partySize: 2,
  startAt: at(start),
  endAt: at(end),
  status: "confirmed",
  locale: "en",
  note: null,
  table: { id: 1, code: "T1" },
  ...over,
});

describe("timeline layout", () => {
  test("gaps: on the slot grid, not in the past, meal ends by closing, clear of bookings and their buffers", () => {
    expect(gapStep(15)).toBe(30);
    expect(gapStep(5)).toBe(30);
    expect(gapStep(45)).toBe(45);
    const busy = busySpans(data(), [booking(1, "12:00", "12:45")]).get(1)!;
    expect(busy).toEqual([{ start: at("12:00"), end: at("12:55") }]);
    // 11:00 起的一餐会压到 12:00 的预订（含缓冲到 12:10）；12:55 之后第一个 30 分钟格是 13:00
    expect(gapStarts(data(), busy, at("10:00"))).toEqual([at("13:00")]);
    expect(gapStarts(data(), [], at("12:40"))).toEqual([at("13:00")]);
    expect(gapStarts(data({ open: [] }), [], at("10:00"))).toEqual([]);
  });

  test("cancelled and no-show free the table; completed too; a seated booking follows its live session", () => {
    const rows = [booking(1, "11:00", "12:00", { status: "cancelled" }), booking(2, "11:00", "12:00", { status: "completed" }), booking(3, "12:00", "13:00", { status: "seated" })];
    const sessions = [{ id: 9, tableId: 2, partySize: 2, reservationId: 3, closed: false, start: at("12:05"), end: at("13:30") }];
    const busy = busySpans(data({ sessions }), rows);
    expect(busy.get(1)).toBeUndefined();
    expect(busy.get(2)).toEqual([{ start: at("12:05"), end: at("13:40") }]);
  });

  test("range covers opening hours and anything outside them, snapped to local hours even in a +05:45 zone", () => {
    const npt = (hhmm: string) => at(hhmm, "+05:45");
    const range = timelineRange(data({ open: [{ start: npt("11:30"), end: npt("14:15") }] }), [], "Asia/Kathmandu");
    expect(range).toEqual({ start: npt("11:00"), end: npt("15:00") });
    expect(timelineRange(data({ open: [] }), [], "Asia/Singapore")).toBeNull();
    expect(timelineRange(data({ open: [] }), [booking(1, "09:30", "10:30")], "Asia/Singapore")).toEqual({ start: at("09:00"), end: at("11:00") });
  });

  test("time choices skip the past", () => {
    expect(slotTimes(data(), at("13:20"))).toEqual([at("13:30"), at("13:45")]);
  });
});
