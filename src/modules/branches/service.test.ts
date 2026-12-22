import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branchHours, branchSpecialDates, branches, brandSettings } from "./schema";
import {
  createBranch,
  getActiveBranchBySlug,
  getBranch,
  getBrandSettings,
  getOpenIntervals,
  getWeeklyHours,
  isBranchOpenAt,
  listSpecialDates,
  replaceSpecialDates,
  replaceWeeklyHours,
  setBranchActive,
  SlugTakenError,
  updateBranch,
} from "./service";

// 测试库在各测试文件间共享：slug 加随机后缀，结束时只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const created: number[] = [];

async function makeBranch(overrides: Partial<typeof branches.$inferInsert> = {}) {
  const [row] = await db
    .insert(branches)
    .values({ slug: `test-${suffix}-${created.length}`, name: { en: "Test", zh: "测试" }, ...overrides })
    .returning();
  created.push(row!.id);
  return row!;
}

afterAll(async () => {
  for (const id of created) await db.delete(branches).where(eq(branches.id, id));
  await pool.end();
});

describe("weekly hours", () => {
  test("saves, reads back as HH:MM, and a second save replaces the first", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [{ weekday: 1, opensAt: "09:00", closesAt: "17:00" }]);
    const saved = await replaceWeeklyHours(branch.id, [
      { weekday: 5, opensAt: "17:30", closesAt: "02:00" },
      { weekday: 5, opensAt: "11:30", closesAt: "14:30" },
    ]);
    expect(saved).toEqual([
      { weekday: 5, opensAt: "11:30", closesAt: "14:30" },
      { weekday: 5, opensAt: "17:30", closesAt: "02:00" },
    ]);
  });

  test("invalid input is rejected and existing hours stay untouched", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [{ weekday: 2, opensAt: "10:00", closesAt: "20:00" }]);
    await expect(
      replaceWeeklyHours(branch.id, [
        { weekday: 5, opensAt: "18:00", closesAt: "02:00" },
        { weekday: 6, opensAt: "01:00", closesAt: "09:00" },
      ]),
    ).rejects.toBeInstanceOf(ZodError);
    expect(await getWeeklyHours(branch.id)).toEqual([{ weekday: 2, opensAt: "10:00", closesAt: "20:00" }]);
  });

  test("the database also refuses impossible rows written around the service", async () => {
    const branch = await makeBranch();
    await expect(
      db.insert(branchHours).values({ branchId: branch.id, weekday: 9, opensAt: "10:00", closesAt: "11:00" }),
    ).rejects.toThrow();
  });

  test("Friday's late period ends on Saturday in the branch's own time zone", async () => {
    const branch = await makeBranch({ timezone: "Asia/Singapore" });
    await replaceWeeklyHours(branch.id, [{ weekday: 5, opensAt: "18:00", closesAt: "02:00" }]);

    expect(await getOpenIntervals(branch, "2026-12-18")).toEqual([
      { start: new Date("2026-12-18T18:00:00+08:00"), end: new Date("2026-12-19T02:00:00+08:00") },
    ]);
    expect(await isBranchOpenAt(branch, new Date("2026-12-19T01:00:00+08:00"))).toBe(true);
    expect(await isBranchOpenAt(branch, new Date("2026-12-19T02:00:00+08:00"))).toBe(false);
  });

  test("deleting a branch deletes its hours", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [{ weekday: 3, opensAt: "10:00", closesAt: "12:00" }]);
    await db.delete(branches).where(eq(branches.id, branch.id));
    expect(await db.select().from(branchHours).where(eq(branchHours.branchId, branch.id))).toEqual([]);
  });
});

describe("two people saving at the same moment", () => {
  test("weekly hours and special dates end up as one of the two versions, never a mix", async () => {
    const branch = await makeBranch();
    const days = (opensAt: string, closesAt: string) => [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opensAt, closesAt }));
    const now = new Date("2026-12-14T12:00:00+08:00");
    const closed = (date: string) => [{ date, periods: [], note: "" }];
    for (let i = 0; i < 5; i++) {
      await Promise.all([replaceWeeklyHours(branch.id, days("09:00", "11:00")), replaceWeeklyHours(branch.id, days("12:00", "14:00"))]);
      expect(new Set((await getWeeklyHours(branch.id)).map((p) => p.opensAt)).size).toBe(1);
      await Promise.all([replaceSpecialDates(branch.id, closed("2026-12-20"), now), replaceSpecialDates(branch.id, closed("2026-12-21"), now)]);
      expect(await listSpecialDates(branch.id)).toHaveLength(1);
    }
  });
});

describe("branches", () => {
  test("inactive branches are hidden from the public slug lookup", async () => {
    const open = await makeBranch();
    const closed = await makeBranch({ isActive: false });
    expect((await getActiveBranchBySlug(open.slug))?.id).toBe(open.id);
    expect(await getActiveBranchBySlug(closed.slug)).toBeNull();
  });

  test("slugs must be URL-safe", async () => {
    await expect(makeBranch({ slug: "Bad Slug!" })).rejects.toThrow();
  });
});

describe("brand settings", () => {
  afterAll(() => db.delete(brandSettings).where(eq(brandSettings.brandId, 1)));

  test("falls back to code defaults when the row is missing", async () => {
    await db.delete(brandSettings).where(eq(brandSettings.brandId, 1));
    expect(await getBrandSettings()).toEqual({ defaultLocale: "en", supportedLocales: ["en", "zh"] });
  });

  test("ignores locales the code does not support yet", async () => {
    await db.insert(brandSettings).values({ brandId: 1, defaultLocale: "zh", supportedLocales: ["zh", "ms", "en"] });
    expect(await getBrandSettings()).toEqual({ defaultLocale: "zh", supportedLocales: ["zh", "en"] });
  });
});

describe("branch details", () => {
  test("create cleans input: lowercases slug, drops blank translations and unsupported languages, empty phone becomes null", async () => {
    const b = await createBranch({
      slug: `  New-${suffix}  `,
      name: { en: "Orchard", zh: "  " },
      address: { en: "1 Orchard Rd" },
      phone: "",
      timezone: "Asia/Singapore",
    });
    created.push(b.id);
    expect(b.slug).toBe(`new-${suffix}`);
    expect(b.name).toEqual({ en: "Orchard" });
    expect(b.phone).toBeNull();

    // 不支持的语种（fr）在校验时被拒绝，不会混进数据库。
    await expect(createBranch({ slug: `fr-${suffix}`, name: { fr: "Verger" } as never })).rejects.toBeInstanceOf(ZodError);
  });

  test("a taken slug gives SlugTakenError, also when the other branch is paused", async () => {
    const existing = await makeBranch({ isActive: false });
    await expect(createBranch({ slug: existing.slug, name: { en: "Dup" } })).rejects.toBeInstanceOf(SlugTakenError);
  });

  test("bad input is refused: no name, bad slug, unknown time zone", async () => {
    await expect(createBranch({ slug: `x-${suffix}`, name: { en: " " } })).rejects.toBeInstanceOf(ZodError);
    await expect(createBranch({ slug: "Bad Slug!", name: { en: "X" } })).rejects.toBeInstanceOf(ZodError);
    await expect(createBranch({ slug: `tz-${suffix}`, name: { en: "X" }, timezone: "Mars/Olympus" })).rejects.toBeInstanceOf(ZodError);
  });

  test("update changes details but never the slug; missing branch returns null", async () => {
    const b = await makeBranch();
    const updated = await updateBranch(b.id, { slug: "hijack", name: { en: "Renamed", zh: "改名" }, timezone: "Asia/Kuala_Lumpur" } as never);
    expect(updated?.slug).toBe(b.slug);
    expect(updated?.name).toEqual({ en: "Renamed", zh: "改名" });
    expect(updated?.timezone).toBe("Asia/Kuala_Lumpur");
    expect(await updateBranch(999_999_999, { name: { en: "Ghost" } })).toBeNull();
  });

  test("pausing hides the branch from guests; reopening brings it back", async () => {
    const b = await makeBranch();
    await setBranchActive(b.id, false);
    expect(await getActiveBranchBySlug(b.slug)).toBeNull();
    expect((await getBranch(b.id))?.isActive).toBe(false); // 后台仍能看到
    await setBranchActive(b.id, true);
    expect((await getActiveBranchBySlug(b.slug))?.id).toBe(b.id);
  });
});

describe("special dates", () => {
  const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
  const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "02:00" };
  const day = (date: string, periods: { opensAt: string; closesAt: string }[] = [], note = "") => ({ date, periods, note });

  test("a closed day has no intervals, the next Friday is unaffected", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [FRIDAY]);
    await replaceSpecialDates(branch.id, [day("2026-12-18", [], "Private event")], NOW);

    expect(await getOpenIntervals(branch, "2026-12-18")).toEqual([]);
    expect(await getOpenIntervals(branch, "2026-12-25")).toEqual([
      { start: new Date("2026-12-25T18:00:00+08:00"), end: new Date("2026-12-26T02:00:00+08:00") },
    ]);
    expect(await listSpecialDates(branch.id)).toEqual([day("2026-12-18", [], "Private event")]);
  });

  test("replacement periods win over weekly hours, including for a weekday that is normally closed", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [FRIDAY]);
    await replaceSpecialDates(
      branch.id,
      [day("2026-12-18", [{ opensAt: "12:00", closesAt: "14:00" }]), day("2026-12-20", [{ opensAt: "10:00", closesAt: "16:00" }])],
      NOW,
    );
    expect(await getOpenIntervals(branch, "2026-12-18")).toEqual([
      { start: new Date("2026-12-18T12:00:00+08:00"), end: new Date("2026-12-18T14:00:00+08:00") },
    ]);
    expect(await getOpenIntervals(branch, "2026-12-20")).toHaveLength(1); // 周日平时休息
  });

  test("isBranchOpenAt follows special dates, and Friday night that began the day before keeps running", async () => {
    const branch = await makeBranch();
    await replaceWeeklyHours(branch.id, [FRIDAY]);
    const sat1am = new Date("2026-12-19T01:00:00+08:00");
    expect(await isBranchOpenAt(branch, sat1am)).toBe(true);

    // 周六休息，不会把周五晚的营业提前掐掉：周五晚归周五。
    await replaceSpecialDates(branch.id, [day("2026-12-19")], NOW);
    expect(await isBranchOpenAt(branch, sat1am)).toBe(true);
    expect(await isBranchOpenAt(branch, new Date("2026-12-19T19:00:00+08:00"))).toBe(false);

    // 周五休息：周五晚根本不开，周六凌晨也就不营业。
    await replaceSpecialDates(branch.id, [day("2026-12-18")], NOW);
    expect(await isBranchOpenAt(branch, new Date("2026-12-18T19:00:00+08:00"))).toBe(false);
    expect(await isBranchOpenAt(branch, sat1am)).toBe(false);
  });

  test("saving replaces today's and later dates but keeps earlier history", async () => {
    const branch = await makeBranch();
    await replaceSpecialDates(branch.id, [day("2026-12-14"), day("2026-12-20")], NOW);
    const tomorrow = new Date("2026-12-15T12:00:00+08:00");
    const after = await replaceSpecialDates(branch.id, [day("2026-12-22")], tomorrow);

    expect(after.map((d) => d.date)).toEqual(["2026-12-22"]); // 返回的是今天及以后
    expect((await listSpecialDates(branch.id)).map((d) => d.date)).toEqual(["2026-12-14", "2026-12-22"]); // 12-14 的历史还在
  });

  test("'today' is the branch's local date: 01:00 in Singapore is still yesterday in New York", async () => {
    const branch = await makeBranch({ timezone: "America/New_York" });
    const instant = new Date("2026-12-15T01:00:00+08:00"); // 纽约 12-14 12:00
    await expect(replaceSpecialDates(branch.id, [day("2026-12-14")], instant)).resolves.toHaveLength(1);
    await expect(replaceSpecialDates(branch.id, [day("2026-12-13")], instant)).rejects.toBeInstanceOf(ZodError);
  });

  test("rejects past, impossible, duplicate and overlapping dates without touching saved data", async () => {
    const branch = await makeBranch();
    await replaceSpecialDates(branch.id, [day("2026-12-18")], NOW);
    const bad = [
      [day("2026-12-13")], // 昨天
      [day("2026-02-30")],
      [day("2026-12-19"), day("2026-12-19")],
      [day("2026-12-19", [{ opensAt: "10:00", closesAt: "14:00" }, { opensAt: "13:00", closesAt: "18:00" }])],
    ];
    for (const entries of bad) await expect(replaceSpecialDates(branch.id, entries, NOW)).rejects.toBeInstanceOf(ZodError);
    expect((await listSpecialDates(branch.id)).map((d) => d.date)).toEqual(["2026-12-18"]);
  });

  test("the database refuses a second row for the same date and malformed periods", async () => {
    const branch = await makeBranch();
    await db.insert(branchSpecialDates).values({ branchId: branch.id, date: "2026-12-18" });
    await expect(db.insert(branchSpecialDates).values({ branchId: branch.id, date: "2026-12-18" })).rejects.toThrow();
    await expect(
      db.insert(branchSpecialDates).values({ branchId: branch.id, date: "2026-12-19", periods: { not: "an array" } as never }),
    ).rejects.toThrow();
  });

  test("an invalid date string yields no intervals instead of a database error", async () => {
    const branch = await makeBranch();
    expect(await getOpenIntervals(branch, "tomorrow")).toEqual([]);
    expect(await getOpenIntervals(branch, "2026-02-30")).toEqual([]);
  });

  test("deleting a branch deletes its special dates", async () => {
    const branch = await makeBranch();
    await replaceSpecialDates(branch.id, [day("2026-12-18")], NOW);
    await db.delete(branches).where(eq(branches.id, branch.id));
    expect(await db.select().from(branchSpecialDates).where(eq(branchSpecialDates.branchId, branch.id))).toEqual([]);
  });
});
