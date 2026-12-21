import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createBranch } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { GET } from "./route";

const suffix = Math.random().toString(36).slice(2, 8);
const slug = `slots-route-${suffix}`;
let branchId = 0;

beforeAll(async () => {
  branchId = (await createBranch({ slug, name: { en: "Slots route" } })).id;
});
afterAll(async () => {
  await db.delete(branches).where(eq(branches.id, branchId));
  await pool.end();
});

const call = (s: string, qs: string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://localhost/api/book/${s}/slots?${qs}`, { headers }), { params: Promise.resolve({ slug: s }) } as never);

describe("GET /api/book/[slug]/slots", () => {
  test("404 for an unknown branch, 400 for a bad date or party size; no-store everywhere", async () => {
    const missing = await call("nope-nope", "date=2026-12-18&party=2");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect((await call(slug, "date=2026-02-30&party=2")).status).toBe(400);
    expect((await call(slug, "date=2026-12-18&party=0")).status).toBe(400);
    expect((await call(slug, "date=2026-12-18")).status).toBe(400);
  });

  test("a branch with no hours/tables answers 200 with an empty list and no suggestions", async () => {
    const res = await call(slug, "date=2026-12-18&party=2");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ slots: [], nextDates: [] });
  });

  test("429 with Retry-After once one IP exceeds 120 reads a minute; other IPs unaffected", async () => {
    const ip = { "x-forwarded-for": "203.0.113.9" };
    let last = 200;
    for (let i = 0; i < 121; i++) last = (await call(slug, "date=2026-12-18&party=2", ip)).status;
    expect(last).toBe(429);
    expect((await call(slug, "date=2026-12-18&party=2", ip)).headers.get("retry-after")).toMatch(/^\d+$/);
    expect((await call(slug, "date=2026-12-18&party=2", { "x-forwarded-for": "203.0.113.10" })).status).toBe(200);
  });
});
