import { describe, expect, test } from "vitest";
import {
  applyClear,
  applyClose,
  applyMove,
  applyOpen,
  applySeat,
  countByState,
  deriveFloor,
  RESERVED_LOOKAHEAD_MS,
  type BoardBlock,
  type BoardSession,
  type BoardTable,
} from "./board";

const now = new Date("2035-06-15T12:00:00Z");
const min = (m: number) => new Date(now.getTime() + m * 60_000);
const areas = [
  { id: 1, name: { en: "Hall" } },
  { id: 2, name: { en: "Patio" } },
  { id: 3, name: { en: "Empty" } },
];
const table = (id: number, code: string, areaId = 1, pos: [number, number] | null = null): BoardTable => ({
  id,
  code,
  areaId,
  capacityMin: 1,
  capacityMax: 4,
  posX: pos?.[0] ?? null,
  posY: pos?.[1] ?? null,
});
const block = (id: number, tableId: number, from: number, to: number, source: BoardBlock["source"] = "reservation"): BoardBlock => ({
  refId: id * 100,
  id,
  tableId,
  source,
  start: min(from),
  end: min(to),
});
const session = (id: number, tableId: number, status: BoardSession["status"], blockId: number | null = null): BoardSession => ({
  id,
  tableId,
  status,
  partySize: 3,
  openedAt: min(-30),
  closedAt: status === "closed" ? min(-1) : null,
  blockId,
});

const floorOf = (tables: BoardTable[], blocks: BoardBlock[] = [], sessions: BoardSession[] = []) =>
  deriveFloor({ areas, tables, blocks, sessions, now });
const stateOf = (f: ReturnType<typeof floorOf>, id: number) => f.tables.find((t) => t.id === id)!.state;

describe("deriveFloor: the four states", () => {
  test("no blocks, no sessions: free", () => {
    expect(stateOf(floorOf([table(1, "A1")]), 1)).toBe("free");
  });

  test("open session is dining; closed session is cleaning", () => {
    const f = floorOf([table(1, "A1"), table(2, "A2")], [], [session(1, 1, "open"), session(2, 2, "closed")]);
    expect(stateOf(f, 1)).toBe("dining");
    expect(stateOf(f, 2)).toBe("cleaning");
    expect(countByState(f.tables)).toEqual({ free: 0, reserved: 0, dining: 1, cleaning: 1 });
  });

  test("a reservation within the next hour makes the table reserved; a later one only shows as a hint", () => {
    const f = floorOf(
      [table(1, "A1"), table(2, "A2"), table(3, "A3")],
      [block(1, 1, 59, 150), block(2, 2, 61, 150), block(3, 3, 60, 150)],
    );
    expect(stateOf(f, 1)).toBe("reserved");
    expect(stateOf(f, 2)).toBe("free"); // 61 分钟后：还早
    expect(f.tables[1]!.nextReservationAt).toBe(min(61).getTime()); // 但卡片上能提示
    expect(stateOf(f, 3)).toBe("reserved"); // 恰好 1 小时：算已订
    expect(RESERVED_LOOKAHEAD_MS).toBe(3_600_000);
  });

  test("a reservation that already started (late guest) is reserved; one that already ended is ignored", () => {
    const f = floorOf([table(1, "A1"), table(2, "A2")], [block(1, 1, -20, 70), block(2, 2, -120, -30)]);
    expect(stateOf(f, 1)).toBe("reserved");
    expect(f.tables[0]!.nextReservationAt).toBe(min(-20).getTime());
    expect(stateOf(f, 2)).toBe("free");
    expect(f.tables[1]!.nextReservationAt).toBeNull();
  });

  test("end is exclusive: a reservation ending exactly now no longer holds the table", () => {
    expect(stateOf(floorOf([table(1, "A1")], [block(1, 1, -60, 0)]), 1)).toBe("free");
  });

  test("dining and cleaning win over an imminent reservation, which is still shown as a hint", () => {
    const f = floorOf(
      [table(1, "A1"), table(2, "A2")],
      [block(1, 1, 20, 100), block(2, 2, 20, 100)],
      [session(1, 1, "open"), session(2, 2, "closed")],
    );
    expect(stateOf(f, 1)).toBe("dining");
    expect(stateOf(f, 2)).toBe("cleaning");
    expect(f.tables[0]!.nextReservationAt).toBe(min(20).getTime());
  });

  test("a walk-in block alone does not make a table reserved or dining", () => {
    expect(stateOf(floorOf([table(1, "A1")], [block(1, 1, -5, 80, "walk_in")]), 1)).toBe("free");
  });

  test("the reservation block a session was seated on is not 'the next booking' of that table", () => {
    const f = floorOf([table(1, "A1")], [block(7, 1, -10, 80)], [session(1, 1, "open", 7)]);
    expect(f.tables[0]!.nextReservationAt).toBeNull();
    expect(f.tables[0]!.session?.expectedEndAt).toBe(min(80).getTime());
  });

  test("session expected end comes from its own block; missing block gives null", () => {
    const f = floorOf([table(1, "A1"), table(2, "A2")], [block(5, 1, -30, 60, "walk_in")], [session(1, 1, "open", 5), session(2, 2, "open", 99)]);
    expect(f.tables[0]!.session).toMatchObject({ id: 1, partySize: 3, expectedEndAt: min(60).getTime(), closedAt: null });
    expect(f.tables[1]!.session?.expectedEndAt).toBeNull();
  });
});

describe("deriveFloor: ordering and areas", () => {
  test("areas in order, tables by plan position (row then column), unplaced last by natural code order", () => {
    const f = floorOf([
      table(1, "A10", 1),
      table(2, "A2", 1),
      table(3, "P1", 2, [0, 0]),
      table(4, "H2", 1, [4, 0]),
      table(5, "H1", 1, [0, 2]),
      table(6, "H3", 1, [0, 0]),
    ]);
    expect(f.tables.map((t) => t.code)).toEqual(["H3", "H2", "H1", "A2", "A10", "P1"]);
  });

  test("areas without tables are dropped; tables in unknown areas are dropped", () => {
    const f = floorOf([table(1, "A1", 1), table(2, "X1", 99)]);
    expect(f.areas.map((a) => a.id)).toEqual([1]);
    expect(f.tables.map((t) => t.id)).toEqual([1]);
  });

  test("timestamps are plain numbers so the floor survives JSON", () => {
    const f = floorOf([table(1, "A1")], [], [session(1, 1, "open")]);
    expect(JSON.parse(JSON.stringify(f))).toEqual(f);
    expect(f.now).toBe(now.getTime());
  });
});

describe("optimistic updates", () => {
  const f = floorOf([table(1, "A1"), table(2, "A2")], [block(1, 2, 30, 100)], [session(1, 1, "open")]);

  test("open", () => {
    const next = applyOpen(f, 2, 4, 90);
    expect(next.tables[1]).toMatchObject({ state: "dining", session: { partySize: 4, expectedEndAt: f.now + 90 * 60_000 } });
    expect(f.tables[1]!.state).toBe("reserved"); // 入参不被修改
  });

  test("close then clear", () => {
    const closed = applyClose(f, 1);
    expect(closed.tables[0]).toMatchObject({ state: "cleaning", session: { closedAt: f.now } });
    expect(applyClear(closed, 1).tables[0]).toMatchObject({ state: "free", session: null });
  });

  test("clear falls back to reserved when a booking is imminent", () => {
    const g = floorOf([table(1, "A1")], [block(1, 1, 20, 100)], [session(1, 1, "closed")]);
    expect(applyClear(g, 1).tables[0]!.state).toBe("reserved");
  });

  test("move carries the session to the new table and frees the old one", () => {
    const next = applyMove(f, 1, 2);
    expect(next.tables[0]).toMatchObject({ state: "free", session: null });
    expect(next.tables[1]).toMatchObject({ state: "dining", session: { id: 1 } });
  });

  test("unknown ids and moving onto itself change nothing", () => {
    expect(applyClose(f, 99)).toEqual(f);
    expect(applyMove(f, 1, 1)).toBe(f);
    expect(applyMove(f, 2, 1)).toBe(f); // 空桌没有会话可挪
  });
});

describe("reservation hand-off to the board", () => {
  test("a reserved table carries the reservation id so the board can seat it; a seated reservation's own block is not the next reservation", () => {
    const f = floorOf([table(1, "A1"), table(2, "A2")], [block(1, 1, 10, 100), block(2, 2, 10, 100)], [session(7, 2, "open", 2)]);
    expect(f.tables[0]!).toMatchObject({ state: "reserved", reservationId: 100 });
    expect(f.tables[1]!).toMatchObject({ state: "dining", reservationId: null, nextReservationAt: null });
  });

  test("applySeat turns the reserved table into dining with the booked party size, without touching other tables", () => {
    const f = floorOf([table(1, "A1"), table(2, "A2")], [block(1, 1, 10, 100)]);
    const withGuest = { ...f, tables: f.tables.map((t) => (t.id === 1 ? { ...t, reservation: { id: 100, guestName: "Alex", partySize: 5, startAt: min(10).getTime(), note: null } } : t)) };
    const seated = applySeat(withGuest, 1);
    expect(seated.tables[0]).toMatchObject({ state: "dining", session: { partySize: 5 }, reservationId: null, reservation: null, nextReservationAt: null });
    expect(seated.tables[1]).toEqual(withGuest.tables[1]);
    expect(withGuest.tables[0]!.state).toBe("reserved");
  });
});
