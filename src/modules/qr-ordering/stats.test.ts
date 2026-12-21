import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { windowFor } from "@/lib/stats-window";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { tableSessions } from "./schema";
import { getSessionStatsByBranchDay } from "./stats";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let n = 0;

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await pool.end();
});

async function newBranch(timezone: string) {
  const [b] = await db.insert(branches).values({ slug: `sst-${suffix}-${branchIds.length}`, name: { en: "Stats test" }, timezone }).returning();
  branchIds.push(b!.id);
  return { id: b!.id, areaId: (await createArea(b!.id, { name: { en: "Hall" } })).id };
}

/** 开一个会话。status 决定时间戳（check 约束要求一一对应）；每个会话一张新桌，免得撞「一桌一个活会话」。 */
async function session(branch: { id: number; areaId: number }, openedAt: string, status: "open" | "closed" | "cleared", partySize: number | null) {
  const table = await createTable(branch.id, { areaId: branch.areaId, code: `T${n++}`, capacityMax: 4 });
  const opened = new Date(openedAt);
  const later = new Date(opened.getTime() + 3_600_000);
  await db.insert(tableSessions).values({
    branchId: branch.id,
    tableId: table.id,
    status,
    partySize,
    openedAt: opened,
    closedAt: status === "open" ? null : later,
    clearedAt: status === "cleared" ? later : null,
  });
}

let sg: Awaited<ReturnType<typeof newBranch>>;
let tokyo: Awaited<ReturnType<typeof newBranch>>;

beforeAll(async () => {
  sg = await newBranch("Asia/Singapore");
  tokyo = await newBranch("Asia/Tokyo");
  await session(sg, "2026-12-16T15:59:59Z", "cleared", 3); // 新加坡 12-16
  await session(sg, "2026-12-16T16:00:00Z", "cleared", 4); // 12-17 00:00（含）
  await session(sg, "2026-12-17T10:00:00Z", "closed", null); // 12-17，没填人数，已结束
  await session(sg, "2026-12-17T11:00:00Z", "open", 2); // 12-17，还在用餐
  await session(sg, "2026-12-17T12:00:00Z", "open", null); // 12-17，还在用餐，没填人数
  await session(sg, "2026-12-17T16:00:00Z", "cleared", 9); // 12-18（不含）
  await session(tokyo, "2026-12-16T15:30:00Z", "cleared", 5); // 东京 12-17 00:30
});

describe("getSessionStatsByBranchDay", () => {
  test("counts sessions, covers and unknown party sizes per branch and local day; settled ones exclude tables still dining", async () => {
    const rows = await getSessionStatsByBranchDay([windowFor(sg.id, "Asia/Singapore", "2026-12-17", "2026-12-17"), windowFor(tokyo.id, "Asia/Tokyo", "2026-12-17", "2026-12-17")]);
    expect(rows).toEqual([
      { branchId: sg.id, day: "2026-12-17", sessions: 4, covers: 6, noParty: 2, settledCovers: 4, settledNoParty: 1 },
      { branchId: tokyo.id, day: "2026-12-17", sessions: 1, covers: 5, noParty: 0, settledCovers: 5, settledNoParty: 0 },
    ]);
  });

  test("a wider range splits by day; the right edge is exclusive", async () => {
    const rows = await getSessionStatsByBranchDay([windowFor(sg.id, "Asia/Singapore", "2026-12-16", "2026-12-18")]);
    expect(rows.map((r) => [r.day, r.sessions, r.covers])).toEqual([
      ["2026-12-16", 1, 3],
      ["2026-12-17", 4, 6],
      ["2026-12-18", 1, 9],
    ]);
    expect(await getSessionStatsByBranchDay([])).toEqual([]);
  });
});
