import { describe, expect, test } from "vitest";
import { floorAttention, isUrgent, tableAttention } from "./attention";
import type { FloorTable } from "./board";

const now = Date.parse("2035-06-15T12:00:00Z");
const at = (m: number) => now + m * 60_000;

const table = (patch: Partial<FloorTable>): FloorTable => ({
  id: 1,
  code: "A1",
  areaId: 1,
  capacityMin: 1,
  capacityMax: 4,
  posX: null,
  posY: null,
  state: "free",
  session: null,
  nextReservationAt: null,
  reservationId: null,
  ...patch,
});
const dining = (openedAgo: number, endIn: number | null, patch: Partial<FloorTable> = {}) =>
  table({ state: "dining", session: { id: 1, partySize: 2, openedAt: at(-openedAgo), closedAt: null, expectedEndAt: endIn === null ? null : at(endIn) }, ...patch });
const cleaning = (closedAgo: number, patch: Partial<FloorTable> = {}) =>
  table({ state: "cleaning", session: { id: 1, partySize: 2, openedAt: at(-90), closedAt: at(-closedAgo), expectedEndAt: null }, ...patch });
const kinds = (t: FloorTable) => tableAttention(t, now).map((a) => `${a.kind}:${a.minutes}`);

describe("tableAttention", () => {
  test("overtime starts 10 minutes past the expected end and turns into forgotten after 3 hours", () => {
    expect(kinds(dining(60, 30))).toEqual([]);
    expect(kinds(dining(99, -9))).toEqual([]);
    expect(kinds(dining(100, -10))).toEqual(["overtime:10"]);
    expect(kinds(dining(269, -179))).toEqual(["overtime:179"]);
    expect(kinds(dining(1320, -180))).toEqual(["forgotten:1320"]);
  });
  test("without an expected end, only a very old session counts as forgotten", () => {
    expect(kinds(dining(359, null))).toEqual([]);
    expect(kinds(dining(360, null))).toEqual(["forgotten:360"]);
  });
  test("cleaning is flagged after 10 minutes", () => {
    expect(kinds(cleaning(9))).toEqual([]);
    expect(kinds(cleaning(10))).toEqual(["cleaning:10"]);
  });
  test("a booking due within 15 minutes (or already due) on an occupied table comes first", () => {
    expect(kinds(dining(30, 60, { nextReservationAt: at(16) }))).toEqual([]);
    expect(kinds(dining(30, 60, { nextReservationAt: at(15) }))).toEqual(["booking:-15"]);
    expect(kinds(dining(100, -10, { nextReservationAt: at(-5) }))).toEqual(["booking:5", "overtime:10"]);
    expect(kinds(cleaning(3, { nextReservationAt: at(10) }))).toEqual(["booking:-10"]);
    // 空桌 / 已订的桌有订座快到了是正常的
    expect(kinds(table({ state: "reserved", nextReservationAt: at(5) }))).toEqual([]);
  });
  test("a guest's request outranks everything, help before bill before water; the bill one says what's still cooking", () => {
    const asked = dining(100, -30, {
      id: 7,
      requests: [
        { id: 1, kind: "water", createdAt: at(-2) },
        { id: 2, kind: "bill", createdAt: at(-1), unserved: 3 },
        { id: 3, kind: "help", createdAt: at(0) },
      ],
    });
    expect(tableAttention(asked, now).map((a) => [a.kind, a.minutes, a.requestId, a.unserved])).toEqual([
      ["help", 0, 3, undefined],
      ["bill", 1, 2, 3],
      ["water", 2, 1, undefined],
      ["overtime", 30, undefined, undefined],
    ]);
    // 提示条里请求每条一项、排在别的桌前面；有请求的桌不再重复列它的超时
    const strip = floorAttention({ now, areas: [], tables: [dining(1500, -1400, { id: 1 }), asked] });
    expect(strip.map((x) => `${x.table.id}:${x.attention.kind}`)).toEqual(["7:help", "7:bill", "1:forgotten", "7:water"]);
    // 关了台的桌不再提
    expect(tableAttention(cleaning(1, { requests: asked.requests }), now)).toEqual([]);
  });

  test("only what can't wait is urgent, and a water call doesn't hide a booking that is due", () => {
    const asked = dining(100, -30, { id: 7, nextReservationAt: at(5), requests: [{ id: 1, kind: "water", createdAt: at(-2) }] });
    expect(tableAttention(asked, now).map((a) => [a.kind, isUrgent(a)])).toEqual([["booking", true], ["water", false], ["overtime", false]]);
    expect(floorAttention({ now, areas: [], tables: [asked] }).map((x) => x.attention.kind)).toEqual(["booking", "water"]);
  });

  test("the strip lists one entry per table, most urgent kind first, then longest waiting", () => {
    const tables = [
      cleaning(20, { id: 1 }),
      dining(100, -15, { id: 2 }),
      dining(1500, -1400, { id: 3 }),
      dining(30, 60, { id: 4 }),
      dining(130, -40, { id: 5 }),
      dining(100, -15, { id: 6, nextReservationAt: at(2) }),
    ];
    expect(floorAttention({ now, areas: [], tables }).map((x) => x.table.id)).toEqual([6, 3, 5, 2, 1]);
  });
});
