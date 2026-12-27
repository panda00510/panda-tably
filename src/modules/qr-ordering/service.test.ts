import { and, eq, inArray } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查占用、清理数据
import {
  createArea,
  createBlock,
  createTable,
  listBlocks,
  setTableActive,
  TableHasLiveSessionError,
  TableHasUpcomingBlocksError,
  TableNotFoundError,
  TableSlotTakenError,
} from "@/modules/branch-tables";
import { floorActionError, runFloorAction } from "./api";
import { tableSessions } from "./schema";
import {
  clearSession,
  closeSession,
  extendSession,
  StayTooLongError,
  getFloor,
  listLiveSessions,
  moveSession,
  openTable,
  SessionNotFoundError,
  setTableActiveGuarded,
  SessionStateError,
  TableBookedError,
  TableInUseError,
} from "./service";

// 测试库在各测试文件间共享：只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

async function makeBranch() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `sessions-${suffix}-${branchIds.length}`, name: { en: "Sessions test" } })
    .returning();
  branchIds.push(b!.id);
  return b!.id;
}

/** 一家新门店 + 一个区域 + 三张桌（T1 T2 T3）。 */
async function setup() {
  const branchId = await makeBranch();
  const area = await createArea(branchId, { name: { en: "Hall" } });
  const [t1, t2, t3] = await Promise.all(["T1", "T2", "T3"].map((code) => createTable(branchId, { areaId: area.id, code, capacityMax: 4 })));
  return { branchId, t1: t1!, t2: t2!, t3: t3! };
}

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length)
      await db.delete(tableBlocks).where(
        inArray(
          tableBlocks.tableId,
          tables.map((t) => t.id),
        ),
      );
    // 区域随门店级联删除；桌台要先删（外键 restrict）
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await pool.end();
});

const MIN = 60_000;
const after = (now: Date, minutes: number) => new Date(now.getTime() + minutes * MIN);
const activeBlocks = async (branchId: number, tableId: number) =>
  (await listBlocks(branchId, { start: new Date(Date.now() - 48 * 60 * MIN), end: new Date(Date.now() + 48 * 60 * MIN) })).filter((b) => b.tableId === tableId);

describe("openTable", () => {
  test("creates an open session and holds the table for the stay with a walk-in block", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, partySize: 3, durationMinutes: 90 }, now);
    expect(s).toMatchObject({ tableId: t1.id, branchId, status: "open", partySize: 3, brandId: 1, closedAt: null, clearedAt: null });
    const blocks = await activeBlocks(branchId, t1.id);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ id: s.blockId, source: "walk_in", refId: s.id, active: true });
    expect(blocks[0]!.during.start.getTime()).toBe(now.getTime());
    expect(blocks[0]!.during.end.getTime()).toBe(after(now, 90).getTime());
    expect((await getFloor(branchId, now)).tables.find((t) => t.id === t1.id)).toMatchObject({
      state: "dining",
      session: { id: s.id, partySize: 3, expectedEndAt: after(now, 90).getTime() },
    });
  });

  test("party size is optional; defaults to 90 minutes; bad input is rejected before touching the table", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    expect(s.partySize).toBeNull();
    for (const bad of [{ partySize: 0 }, { partySize: 101 }, { partySize: 1.5 }, { durationMinutes: 5 }, { durationMinutes: 9999 }, { tableId: -1 }]) {
      await expect(openTable(branchId, { tableId: t1.id, ...bad })).rejects.toBeInstanceOf(ZodError);
    }
    expect(await listLiveSessions(branchId)).toHaveLength(1);
  });

  test("unknown, archived and other-branch tables are not found", async () => {
    const a = await setup();
    const b = await setup();
    await expect(openTable(a.branchId, { tableId: 999_999_999 })).rejects.toBeInstanceOf(TableNotFoundError);
    await expect(openTable(a.branchId, { tableId: b.t1.id })).rejects.toBeInstanceOf(TableNotFoundError);
    await setTableActive(a.branchId, a.t2.id, false);
    await expect(openTable(a.branchId, { tableId: a.t2.id })).rejects.toBeInstanceOf(TableNotFoundError);
    expect(await listLiveSessions(a.branchId)).toEqual([]);
  });

  test("10 staff opening the same table at once: exactly one wins, the rest get TableInUseError", async () => {
    const { branchId, t1 } = await setup();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => openTable(branchId, { tableId: t1.id, partySize: 2 })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected).toHaveLength(9);
    for (const r of rejected) expect(r.reason).toMatchObject({ name: "Error", state: "dining", tableId: t1.id });
    expect(rejected.every((r) => r.reason instanceof TableInUseError)).toBe(true);
    expect(await listLiveSessions(branchId)).toHaveLength(1);
    expect(await activeBlocks(branchId, t1.id)).toHaveLength(1); // 输家没有留下占用
  });

  test("the unique index is the arbiter: a second live session on one table is rejected by the database itself", async () => {
    const { branchId, t1 } = await setup();
    await openTable(branchId, { tableId: t1.id });
    await expect(db.insert(tableSessions).values({ branchId, tableId: t1.id })).rejects.toMatchObject({ cause: { code: "23505" } });
  });

  test("a table needing cleaning can't be opened until it's cleared", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    await closeSession(branchId, s.id);
    await expect(openTable(branchId, { tableId: t1.id })).rejects.toMatchObject({ state: "cleaning" });
    await clearSession(branchId, s.id);
    await expect(openTable(branchId, { tableId: t1.id })).resolves.toMatchObject({ status: "open" });
  });

  test("a booking later in the stay window blocks the opening and says when it starts; nothing is left behind", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    await createBlock({ tableId: t1.id, start: after(now, 45), end: after(now, 135), source: "reservation" });
    const err = await openTable(branchId, { tableId: t1.id, durationMinutes: 90 }, now).catch((e) => e);
    expect(err).toBeInstanceOf(TableBookedError);
    expect(err.startsAt.getTime()).toBe(after(now, 45).getTime());
    expect(await listLiveSessions(branchId)).toEqual([]);
    expect(await activeBlocks(branchId, t1.id)).toHaveLength(1); // 只有那条订座
    // 缩短到订座之前就行；首尾相接（半开区间）不算冲突
    await expect(openTable(branchId, { tableId: t1.id, durationMinutes: 45 }, now)).resolves.toMatchObject({ status: "open" });
  });

  test("a booking that is running right now blocks the opening (startsAt is not in the future)", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    await createBlock({ tableId: t1.id, start: after(now, -10), end: after(now, 80), source: "reservation" });
    const err = await openTable(branchId, { tableId: t1.id }, now).catch((e) => e);
    expect(err).toBeInstanceOf(TableBookedError);
    expect(err.startsAt.getTime()).toBeLessThanOrEqual(now.getTime());
  });

  test("a booking that already ended doesn't matter", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    await createBlock({ tableId: t1.id, start: after(now, -120), end: after(now, -1), source: "reservation" });
    await expect(openTable(branchId, { tableId: t1.id }, now)).resolves.toMatchObject({ status: "open" });
  });

  test("a booking landing at the same moment loses or wins cleanly: never both", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const [open, book] = await Promise.allSettled([
      openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now),
      createBlock({ tableId: t1.id, start: after(now, 30), end: after(now, 120), source: "reservation" }),
    ]);
    expect([open.status, book.status].filter((s) => s === "fulfilled")).toHaveLength(1);
    if (open.status === "rejected") expect(open.reason).toBeInstanceOf(TableBookedError);
    if (book.status === "rejected") expect(book.reason).toBeInstanceOf(TableSlotTakenError);
    expect((await listLiveSessions(branchId)).length).toBe(open.status === "fulfilled" ? 1 : 0);
  });

  test("a table with a live session can't be archived (its walk-in block is still active)", async () => {
    const { branchId, t1 } = await setup();
    await openTable(branchId, { tableId: t1.id });
    await expect(setTableActive(branchId, t1.id, false)).rejects.toBeInstanceOf(TableHasUpcomingBlocksError);
  });
});

describe("closeSession and clearSession", () => {
  test("close: dining -> needs cleaning, releases the hold so the slot can be booked straight away", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 120 }, now);
    const closed = await closeSession(branchId, s.id, after(now, 50));
    expect(closed).toMatchObject({ status: "closed", clearedAt: null });
    expect(closed.closedAt?.getTime()).toBe(after(now, 50).getTime());
    expect(await activeBlocks(branchId, t1.id)).toEqual([]);
    // 占用释放了：同一时段马上可以被订走（预订引擎会看到这张桌空出来）
    await expect(createBlock({ tableId: t1.id, start: after(now, 60), end: after(now, 100), source: "reservation" })).resolves.toBeDefined();
    const floor = await getFloor(branchId, after(now, 55));
    expect(floor.tables.find((t) => t.id === t1.id)).toMatchObject({ state: "cleaning", session: { closedAt: after(now, 50).getTime() } });
  });

  test("close is idempotent: closing twice, or closing a cleared session, changes nothing", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    const first = await closeSession(branchId, s.id);
    const again = await closeSession(branchId, s.id);
    expect(again.closedAt).toEqual(first.closedAt);
    await clearSession(branchId, s.id);
    expect(await closeSession(branchId, s.id)).toMatchObject({ status: "cleared" });
  });

  test("two staff closing the same table at once both succeed; the hold is released once", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    const results = await Promise.all([closeSession(branchId, s.id), closeSession(branchId, s.id), closeSession(branchId, s.id)]);
    expect(results.every((r) => r.status === "closed")).toBe(true);
    expect(new Set(results.map((r) => r.closedAt?.getTime())).size).toBe(1);
    expect(await activeBlocks(branchId, t1.id)).toEqual([]);
  });

  test("clear: needs cleaning -> free; idempotent; frees the table for the next party", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id }, now);
    await closeSession(branchId, s.id, after(now, 30));
    const cleared = await clearSession(branchId, s.id, after(now, 35));
    expect(cleared).toMatchObject({ status: "cleared" });
    expect(cleared.clearedAt?.getTime()).toBe(after(now, 35).getTime());
    expect(await clearSession(branchId, s.id)).toMatchObject({ status: "cleared", clearedAt: cleared.clearedAt });
    expect((await getFloor(branchId, after(now, 36))).tables.find((t) => t.id === t1.id)?.state).toBe("free");
    expect(await listLiveSessions(branchId)).toEqual([]);
    await expect(openTable(branchId, { tableId: t1.id }, after(now, 40))).resolves.toMatchObject({ status: "open" });
  });

  test("a session that is still dining can't be cleared", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    await expect(clearSession(branchId, s.id)).rejects.toBeInstanceOf(SessionStateError);
    expect((await listLiveSessions(branchId))[0]).toMatchObject({ status: "open" });
  });

  test("another branch's session id is 'not found' for every operation, and nothing changes", async () => {
    const a = await setup();
    const b = await setup();
    const s = await openTable(a.branchId, { tableId: a.t1.id });
    await expect(closeSession(b.branchId, s.id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(clearSession(b.branchId, s.id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(moveSession(b.branchId, s.id, b.t2.id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(closeSession(a.branchId, 999_999_999)).rejects.toBeInstanceOf(SessionNotFoundError);
    expect((await listLiveSessions(a.branchId))[0]).toMatchObject({ id: s.id, status: "open" });
  });

  test("DB check: timestamps must match the status even when written around the service", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    await expect(db.update(tableSessions).set({ status: "cleared" }).where(eq(tableSessions.id, s.id))).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(db.update(tableSessions).set({ status: "closed" }).where(eq(tableSessions.id, s.id))).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});

describe("moveSession", () => {
  test("moves the guests and their hold to a free table; the old table frees up", async () => {
    const { branchId, t1, t2 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, partySize: 4, durationMinutes: 120 }, now);
    const oldBlockId = s.blockId!;
    const moved = await moveSession(branchId, s.id, t2.id, after(now, 20));
    expect(moved).toMatchObject({ id: s.id, tableId: t2.id, status: "open", partySize: 4 });
    expect(moved.blockId).not.toBe(oldBlockId);
    expect(await activeBlocks(branchId, t1.id)).toEqual([]);
    const [block] = await activeBlocks(branchId, t2.id);
    expect(block).toMatchObject({ id: moved.blockId, source: "walk_in", refId: s.id });
    expect(block!.during.start.getTime()).toBe(after(now, 20).getTime());
    expect(block!.during.end.getTime()).toBe(after(now, 120).getTime()); // 保持原来的结束时间
    const floor = await getFloor(branchId, after(now, 21));
    expect(floor.tables.find((t) => t.id === t1.id)).toMatchObject({ state: "free", session: null });
    expect(floor.tables.find((t) => t.id === t2.id)).toMatchObject({ state: "dining", session: { id: s.id } });
  });

  test("a stay that already overran its hold gets at least 30 more minutes on the new table", async () => {
    const { branchId, t1, t2 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now);
    const moved = await moveSession(branchId, s.id, t2.id, after(now, 75));
    const [block] = await activeBlocks(branchId, t2.id);
    expect(block!.id).toBe(moved.blockId);
    expect(block!.during.end.getTime()).toBe(after(now, 105).getTime());
  });

  test("moving a seated reservation whose hold ended more than 24 hours ago still keeps its reservation source and refId", async () => {
    const { branchId, t1, t2 } = await setup();
    const pastStart = new Date(Date.now() - 30 * 60 * MIN);
    const pastEnd = new Date(Date.now() - 28 * 60 * MIN);
    const resvBlock = await createBlock({ tableId: t1.id, start: pastStart, end: pastEnd, source: "reservation", refId: 4242 });
    const s = await openTable(branchId, { tableId: t1.id, blockId: resvBlock.id, partySize: 4 }, pastStart);
    const now = new Date();
    const moved = await moveSession(branchId, s.id, t2.id, now);
    const [block] = await activeBlocks(branchId, t2.id);
    expect(block).toMatchObject({ id: moved.blockId, source: "reservation", refId: 4242, active: true });
    expect(block!.during.end.getTime()).toBe(after(now, 30).getTime());
  });

  test("moving onto the table you're already on does nothing", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    expect(await moveSession(branchId, s.id, t1.id)).toMatchObject({ tableId: t1.id, blockId: s.blockId });
    expect(await activeBlocks(branchId, t1.id)).toHaveLength(1);
  });

  test("target in use (dining or needs cleaning) is refused and nothing changes", async () => {
    const { branchId, t1, t2, t3 } = await setup();
    const a = await openTable(branchId, { tableId: t1.id });
    const b = await openTable(branchId, { tableId: t2.id });
    await expect(moveSession(branchId, a.id, t2.id)).rejects.toMatchObject({ state: "dining" });
    await closeSession(branchId, b.id);
    await expect(moveSession(branchId, a.id, t2.id)).rejects.toMatchObject({ state: "cleaning" });
    await expect(moveSession(branchId, a.id, t2.id)).rejects.toBeInstanceOf(TableInUseError);
    expect((await listLiveSessions(branchId)).find((s) => s.id === a.id)).toMatchObject({ tableId: t1.id, blockId: a.blockId });
    expect(await activeBlocks(branchId, t1.id)).toHaveLength(1);
    expect(await activeBlocks(branchId, t3.id)).toEqual([]);
  });

  test("target with a booking inside the hold is refused with the booking's start; the old table keeps its hold", async () => {
    const { branchId, t1, t2 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 90 }, now);
    await createBlock({ tableId: t2.id, start: after(now, 60), end: after(now, 150), source: "reservation" });
    const err = await moveSession(branchId, s.id, t2.id, after(now, 10)).catch((e) => e);
    expect(err).toBeInstanceOf(TableBookedError);
    expect(err.startsAt.getTime()).toBe(after(now, 60).getTime());
    expect((await listLiveSessions(branchId))[0]).toMatchObject({ tableId: t1.id, blockId: s.blockId });
    expect(await activeBlocks(branchId, t1.id)).toHaveLength(1);
  });

  test("only a dining session can move; archived, unknown and other-branch targets are not found", async () => {
    const a = await setup();
    const b = await setup();
    const s = await openTable(a.branchId, { tableId: a.t1.id });
    await expect(moveSession(a.branchId, s.id, b.t1.id)).rejects.toBeInstanceOf(TableNotFoundError);
    await expect(moveSession(a.branchId, s.id, 999_999_999)).rejects.toBeInstanceOf(TableNotFoundError);
    await setTableActive(a.branchId, a.t3.id, false);
    await expect(moveSession(a.branchId, s.id, a.t3.id)).rejects.toBeInstanceOf(TableNotFoundError);
    await closeSession(a.branchId, s.id);
    await expect(moveSession(a.branchId, s.id, a.t2.id)).rejects.toBeInstanceOf(SessionStateError);
  });

  test("two parties moving onto the same free table at once: exactly one wins, the loser is told the table is in use", async () => {
    const { branchId, t1, t2, t3 } = await setup();
    const a = await openTable(branchId, { tableId: t1.id });
    const b = await openTable(branchId, { tableId: t2.id });
    const results = await Promise.allSettled([moveSession(branchId, a.id, t3.id), moveSession(branchId, b.id, t3.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect(lost.reason).toBeInstanceOf(TableInUseError);
    const live = await listLiveSessions(branchId);
    expect(live.map((s) => s.tableId).sort()).toEqual(expect.arrayContaining([t3.id]));
    expect(new Set(live.map((s) => s.tableId)).size).toBe(2); // 每张桌至多一个会话
    // 输家留在原桌，原桌的占用还在
    const loserId = results[0]!.status === "rejected" ? a.id : b.id;
    const loser = live.find((s) => s.id === loserId)!;
    expect(await activeBlocks(branchId, loser.tableId)).toHaveLength(1);
  });

  test("a move racing a close on the same session ends in a consistent state", async () => {
    const { branchId, t1, t2 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    await Promise.allSettled([moveSession(branchId, s.id, t2.id), closeSession(branchId, s.id)]);
    const [row] = await db.select().from(tableSessions).where(eq(tableSessions.id, s.id));
    expect(row!.status).toBe("closed"); // 无论谁先，最终都是关台
    const held = (await activeBlocks(branchId, t1.id)).length + (await activeBlocks(branchId, t2.id)).length;
    expect(held).toBe(0); // 没有遗留的占用
  });
});

describe("runFloorAction (what the board's buttons call)", () => {
  test("success returns the fresh floor; business errors become results with the fresh floor, unknown errors throw", async () => {
    const { branchId, t1 } = await setup();
    const ok = await runFloorAction(branchId, () => openTable(branchId, { tableId: t1.id, partySize: 2 }));
    expect(ok.ok).toBe(true);
    expect(ok.floor.tables.find((t) => t.id === t1.id)?.state).toBe("dining");

    const inUse = await runFloorAction(branchId, () => openTable(branchId, { tableId: t1.id }));
    expect(inUse).toMatchObject({ ok: false, error: "inUse", inUse: "dining" });
    expect(inUse.floor.tables.find((t) => t.id === t1.id)?.state).toBe("dining");

    expect(await runFloorAction(branchId, () => openTable(branchId, { tableId: 0 }))).toMatchObject({ ok: false, error: "invalid" });
    expect(await runFloorAction(branchId, () => closeSession(branchId, 999_999_999))).toMatchObject({ ok: false, error: "notFound" });
    const [live] = await listLiveSessions(branchId);
    expect(await runFloorAction(branchId, () => clearSession(branchId, live!.id))).toMatchObject({ ok: false, error: "badState" });
    await expect(runFloorAction(branchId, () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  test("a booking conflict reports when the booking starts (ms), as a plain number", async () => {
    const { branchId, t1 } = await setup();
    const start = after(new Date(), 30);
    await createBlock({ tableId: t1.id, start, end: after(start, 90), source: "reservation" });
    const r = await runFloorAction(branchId, () => openTable(branchId, { tableId: t1.id, durationMinutes: 60 }));
    expect(r).toMatchObject({ ok: false, error: "booked", startsAt: start.getTime() });
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(r.floor.tables.find((t) => t.id === t1.id)?.state).toBe("reserved"); // 30 分钟后有订座 → 已订
  });
});

test("sessions never leak across branches in getFloor / listLiveSessions", async () => {
  const a = await setup();
  const b = await setup();
  await openTable(a.branchId, { tableId: a.t1.id });
  expect((await listLiveSessions(b.branchId)).length).toBe(0);
  expect((await getFloor(b.branchId)).tables.every((t) => t.state === "free")).toBe(true);
  const rows = await db.select().from(tableSessions).where(and(eq(tableSessions.branchId, a.branchId)));
  expect(rows).toHaveLength(1);
});

describe("extendSession (D9: +30 minutes on a dining table)", () => {
  test("pushes the hold's end out by 30 minutes; the board's expected end follows; the start is untouched", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now);
    const r = await extendSession(branchId, s.id, after(now, 10));
    expect(r.endsAt.getTime()).toBe(after(now, 90).getTime());
    const [block] = await activeBlocks(branchId, t1.id);
    expect(block!.during.start.getTime()).toBe(now.getTime());
    expect(block!.during.end.getTime()).toBe(after(now, 90).getTime());
    expect((await getFloor(branchId, after(now, 10))).tables.find((t) => t.id === t1.id)?.session?.expectedEndAt).toBe(after(now, 90).getTime());
    // 再点一次：再加 30 分钟（不自动、每次都由员工点）
    expect((await extendSession(branchId, s.id, after(now, 20))).endsAt.getTime()).toBe(after(now, 120).getTime());
  });

  test("already overtime: counts 30 minutes from now, not from the stale end", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 30 }, now);
    const later = after(now, 50); // 超时 20 分钟
    expect((await extendSession(branchId, s.id, later)).endsAt.getTime()).toBe(after(later, 30).getTime());
  });

  test("an overtime stay still shows its expected end on the board (so the overtime badge and the extend button have something to work from)", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 30 }, now);
    const late = (await getFloor(branchId, after(now, 50))).tables.find((t) => t.id === t1.id)!;
    expect(late.state).toBe("dining");
    expect(late.session?.expectedEndAt).toBe(after(now, 30).getTime());
    await extendSession(branchId, s.id, after(now, 50));
    expect((await getFloor(branchId, after(now, 60))).tables.find((t) => t.id === t1.id)?.session?.expectedEndAt).toBe(after(now, 80).getTime());
  });

  test("a booking right after refuses it with the booking's start; nothing changes; a booking further out lets it through", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now);
    await createBlock({ tableId: t1.id, start: after(now, 75), end: after(now, 135), source: "reservation" });
    const err = await extendSession(branchId, s.id, after(now, 5)).catch((e) => e); // 想延到 90，75 分钟有订座
    expect(err).toBeInstanceOf(TableBookedError);
    expect(err.startsAt.getTime()).toBe(after(now, 75).getTime());
    expect((await activeBlocks(branchId, t1.id)).find((b) => b.id === s.blockId)!.during.end.getTime()).toBe(after(now, 60).getTime());
    // 订座在 90 分钟及以后：延 30 分钟刚好够（首尾相接不算冲突）
    const free = await setup();
    const s2 = await openTable(free.branchId, { tableId: free.t1.id, durationMinutes: 60 }, now);
    await createBlock({ tableId: free.t1.id, start: after(now, 90), end: after(now, 150), source: "reservation" });
    await expect(extendSession(free.branchId, s2.id, after(now, 5))).resolves.toMatchObject({ endsAt: after(now, 90) });
  });

  test("a stay is capped at 24 hours: up to the limit is fine, past it is its own error and nothing changes", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now);
    await expect(extendSession(branchId, s.id, after(now, 24 * 60 - 30))).resolves.toMatchObject({ endsAt: after(now, 24 * 60) });
    const err = await extendSession(branchId, s.id, after(now, 24 * 60 - 30)).catch((e) => e);
    expect(err).toBeInstanceOf(StayTooLongError);
    expect(floorActionError(err)).toEqual({ ok: false, error: "tooLong" });
    expect((await activeBlocks(branchId, t1.id))[0]!.during.end.getTime()).toBe(after(now, 24 * 60).getTime());
  });

  test("only a dining session can be extended; unknown and other-branch sessions are not found", async () => {
    const { branchId, t1 } = await setup();
    const other = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    await expect(extendSession(other.branchId, s.id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(extendSession(branchId, 0)).rejects.toBeInstanceOf(SessionNotFoundError);
    await closeSession(branchId, s.id);
    await expect(extendSession(branchId, s.id)).rejects.toBeInstanceOf(SessionStateError);
    await clearSession(branchId, s.id);
    await expect(extendSession(branchId, s.id)).rejects.toBeInstanceOf(SessionStateError);
  });

  test("two staff extending at once both succeed one after the other (+60 in total); a booking racing in never overlaps", async () => {
    const { branchId, t1 } = await setup();
    const now = new Date();
    const s = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, now);
    await Promise.all([extendSession(branchId, s.id, after(now, 5)), extendSession(branchId, s.id, after(now, 5))]);
    expect((await activeBlocks(branchId, t1.id))[0]!.during.end.getTime()).toBe(after(now, 120).getTime());

    const racing = await setup();
    const s2 = await openTable(racing.branchId, { tableId: racing.t1.id, durationMinutes: 60 }, now);
    const [ext, book] = await Promise.allSettled([
      extendSession(racing.branchId, s2.id, after(now, 5)),
      createBlock({ tableId: racing.t1.id, start: after(now, 70), end: after(now, 130), source: "reservation" }),
    ]);
    expect([ext.status, book.status].filter((x) => x === "fulfilled")).toHaveLength(1); // 延长 [60,90) 和订座 [70,130) 重叠：只会成一个
    if (ext.status === "rejected") expect(ext.reason).toBeInstanceOf(TableBookedError);
    if (book.status === "rejected") expect(book.reason).toBeInstanceOf(TableSlotTakenError);
  });
});

describe("setTableActiveGuarded (D10: no archiving a table with a live session)", () => {
  test("dining and needs-cleaning tables are refused; once cleared it archives; restore always works", async () => {
    const { branchId, t1 } = await setup();
    const s = await openTable(branchId, { tableId: t1.id });
    const dining = await setTableActiveGuarded(branchId, t1.id, false).catch((e) => e);
    expect(dining).toBeInstanceOf(TableHasLiveSessionError);
    expect(dining.state).toBe("dining");
    await closeSession(branchId, s.id); // 待清台：占用已释放，原来的检查拦不住它
    await expect(setTableActive(branchId, t1.id, false)).resolves.toBe(true); // 对照：没有守卫时它会被归档……
    await setTableActive(branchId, t1.id, true);
    const cleaning = await setTableActiveGuarded(branchId, t1.id, false).catch((e) => e);
    expect(cleaning).toBeInstanceOf(TableHasLiveSessionError);
    expect(cleaning.state).toBe("cleaning");
    await clearSession(branchId, s.id);
    await expect(setTableActiveGuarded(branchId, t1.id, false)).resolves.toBe(true);
    await expect(setTableActiveGuarded(branchId, t1.id, true)).resolves.toBe(true);
  });

  test("a table with other live sessions elsewhere archives fine; archive and open racing never leave a dining archived table", async () => {
    const { branchId, t1, t2 } = await setup();
    await openTable(branchId, { tableId: t2.id });
    await expect(setTableActiveGuarded(branchId, t1.id, false)).resolves.toBe(true);
    const r = await setup();
    const results = await Promise.allSettled([setTableActiveGuarded(r.branchId, r.t1.id, false), openTable(r.branchId, { tableId: r.t1.id })]);
    const archived = results[0].status === "fulfilled";
    const opened = results[1].status === "fulfilled";
    expect(archived && opened).toBe(false); // 不会既归档又开台
    const [row] = await db.select().from(diningTables).where(eq(diningTables.id, r.t1.id));
    if (opened) expect(row!.isActive).toBe(true);
  });
});

// 并发压测抓到过：开台先写会话、后锁桌台行，换桌先锁桌台行、后改会话，两边顺序相反就死锁，换桌的人看到数据库原始错误。
describe("换桌和散客开台抢同一张空桌", () => {
  const blockedBy = async (pid: number) => {
    let found = 0;
    await expect
      .poll(async () => (found = (await pool.query("select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [pid])).rows[0]?.pid ?? 0))
      .toBeGreaterThan(0);
    return found;
  };
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  test("换桌成功，开台得到「桌上有客人」，没有死锁", async () => {
    const { branchId, t1, t2 } = await setup();
    const now = new Date();
    const party = await openTable(branchId, { tableId: t1.id, partySize: 2 }, now);
    // 「别人」占着 T2 这个时段但还没提交：换桌会在锁住 T2 之后停在写占用上，开台这时进来。
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query(
        "insert into table_blocks (brand_id, table_id, during, source, ref_id) values (1, $1, tstzrange(now() - interval '1 hour', now() + interval '3 hours'), 'walk_in', 1)",
        [t2.id],
      );
      const me = (await other.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const moving = failure(moveSession(branchId, party.id, t2.id, now));
      const movingPid = await blockedBy(me);
      const opening = failure(openTable(branchId, { tableId: t2.id, partySize: 2 }, now));
      await blockedBy(movingPid);
      await other.query("rollback");
      expect(await moving).toBeNull();
      expect(await opening).toBeInstanceOf(TableInUseError);
    } finally {
      other.release(true);
    }
  });
});
