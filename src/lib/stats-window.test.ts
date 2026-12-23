import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { db } from "@/lib/db";
import { windowFor, windowsTable, type BranchWindow } from "./stats-window";

describe("windowFor", () => {
  test("a Singapore day is [16:00Z the day before, 16:00Z)", () => {
    const w = windowFor(1, "Asia/Singapore", "2026-12-17", "2026-12-17");
    expect(w.from.toISOString()).toBe("2026-12-16T16:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-12-17T16:00:00.000Z");
  });

  test("the same calendar range is a different instant window in each time zone", () => {
    const sg = windowFor(1, "Asia/Singapore", "2026-12-10", "2026-12-16");
    const tokyo = windowFor(2, "Asia/Tokyo", "2026-12-10", "2026-12-16");
    expect(sg.from.getTime() - tokyo.from.getTime()).toBe(3_600_000); // 新加坡比东京晚 1 小时过午夜
    expect(tokyo.to.getTime() - tokyo.from.getTime()).toBe(7 * 86_400_000);
  });

  test("daylight saving: a New York range across the spring-forward day is one hour short", () => {
    const w = windowFor(3, "America/New_York", "2026-03-08", "2026-03-08");
    expect(w.to.getTime() - w.from.getTime()).toBe(23 * 3_600_000);
  });
});

describe("windowsTable", () => {
  const read = async (windows: BranchWindow[]) =>
    (await db.execute<Record<string, unknown>>(sql`SELECT w.branch_id, w.tz, w.from_at, w.to_at, w.day FROM ${windowsTable(windows)} ORDER BY w.branch_id`)).rows;

  test("keeps each window's values together; no day is NULL; no windows is an empty table", async () => {
    const a = windowFor(1, "Asia/Singapore", "2026-12-17", "2026-12-17");
    const b = { ...windowFor(2, "America/New_York", "2026-12-17", "2026-12-17"), day: "2026-12-17" };
    const row = (w: BranchWindow) => ({ branch_id: w.branchId, tz: w.timeZone, from_at: w.from, to_at: w.to, day: w.day ?? null });
    const rows = (await read([b, a])).map((r) => ({ ...r, from_at: new Date(r.from_at as string), to_at: new Date(r.to_at as string) }));
    expect(rows).toEqual([row(a), row(b)]);
    expect(await read([])).toEqual([]);
  });

  test("one window per branch and day scales: 600 branches × 92 days", async () => {
    const w = { ...windowFor(1, "Asia/Singapore", "2026-12-17", "2026-12-17"), day: "2026-12-17" };
    const { rows } = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${windowsTable(Array.from({ length: 55_200 }, () => w))}`);
    expect(rows[0]!.n).toBe(55_200);
  });
});
