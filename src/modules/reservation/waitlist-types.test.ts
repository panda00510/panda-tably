import { describe, expect, test } from "vitest";
import type { Floor, FloorTable } from "@/modules/branch-tables";
import { fittingFree, quoteWait, suggestSeats, tableOutlook, type WaitTable } from "./waitlist-types";

const NOW = Date.parse("2026-12-18T19:00:00+08:00");
const min = (m: number) => NOW + m * 60_000;
const rules = { durationMinutes: 90, turnoverMinutes: 10 };

const floorTable = (id: number, capacityMax: number, over: Partial<FloorTable> = {}): FloorTable => ({
  id,
  code: `T${id}`,
  areaId: 1,
  capacityMin: 1,
  capacityMax,
  posX: null,
  posY: null,
  state: "free",
  session: null,
  nextReservationAt: null,
  reservationId: null,
  ...over,
});
const dining = (endsInMinutes: number | null) => ({
  state: "dining" as const,
  session: { id: 1, partySize: 2, openedAt: min(-60), closedAt: null, expectedEndAt: endsInMinutes === null ? null : min(endsInMinutes) },
});
const outlook = (...tables: FloorTable[]) => tableOutlook({ now: NOW, areas: [], tables } satisfies Floor, rules);

describe("tableOutlook", () => {
  test("free, booked later, booked soon, dining, overtime, cleaning, unknown", () => {
    const [free, later, soon, eating, over, dirty, unknown] = outlook(
      floorTable(1, 4),
      floorTable(2, 4, { nextReservationAt: min(45) }),
      floorTable(3, 4, { state: "reserved", nextReservationAt: min(10) }),
      floorTable(4, 4, dining(20)),
      floorTable(5, 4, dining(-30)),
      floorTable(6, 4, { state: "cleaning" }),
      floorTable(7, 4, dining(null)),
    );
    expect(free).toMatchObject({ free: true, until: null, inMinutes: 0 });
    expect(later).toMatchObject({ free: true, until: min(45), inMinutes: 0 });
    // 10 分钟后有订座：坐不下一拨人，要等那拨吃完（10 + 90 + 10）
    expect(soon).toMatchObject({ free: false, inMinutes: 110 });
    expect(eating).toMatchObject({ free: false, inMinutes: 30 });
    expect(over).toMatchObject({ free: false, inMinutes: 10 });
    expect(dirty).toMatchObject({ free: false, inMinutes: 10 });
    expect(unknown).toMatchObject({ free: false, inMinutes: null });
  });
});

const table = (id: number, capacityMax: number, over: Partial<WaitTable> = {}): WaitTable => ({ id, code: `T${id}`, capacityMax, free: true, until: null, inMinutes: 0, ...over });
const party = (id: number, partySize: number, waited: number) => ({ id, partySize, createdAt: min(-waited) });

describe("suggestSeats", () => {
  test("longest wait first, one table each, smallest fitting table, full-meal tables before squeezed ones", () => {
    const tables = [table(1, 6), table(2, 2), table(3, 4, { until: min(40) }), table(4, 4, { free: false, inMinutes: 20 })];
    const picks = suggestSeats([party(10, 2, 5), party(11, 2, 30), party(12, 5, 20), party(13, 8, 60)], tables);
    expect(picks.get(11)?.id).toBe(2);
    expect(picks.get(12)?.id).toBe(1);
    expect(picks.get(10)?.id).toBe(3);
    expect(picks.has(13)).toBe(false);
    expect(fittingFree(tables, 3).map((t) => t.id)).toEqual([1, 3]);
  });
});

describe("quoteWait", () => {
  const tables = [table(1, 2, { free: false, inMinutes: 12 }), table(2, 4, { free: false, inMinutes: 31 }), table(3, 4, { free: false, inMinutes: null })];

  test("earliest fitting table, rounded up to 5 minutes; parties ahead take tables first", () => {
    expect(quoteWait(2, [], tables)).toEqual({ kind: "minutes", minutes: 15 });
    expect(quoteWait(2, [party(1, 2, 10)], tables)).toEqual({ kind: "minutes", minutes: 35 });
    expect(quoteWait(4, [party(1, 2, 10)], tables)).toEqual({ kind: "minutes", minutes: 35 });
    expect(quoteWait(2, [], [table(1, 2)])).toEqual({ kind: "minutes", minutes: 0 });
  });

  test("says when it cannot estimate, or no table is big enough", () => {
    expect(quoteWait(4, [party(1, 3, 10)], tables)).toEqual({ kind: "unknown" });
    expect(quoteWait(9, [], tables)).toEqual({ kind: "tooBig", largest: 4 });
    expect(quoteWait(2, [], [])).toEqual({ kind: "tooBig", largest: 0 });
  });
});
