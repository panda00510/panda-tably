import { afterAll, describe, expect, test, vi } from "vitest";
import { pool } from "@/lib/db";
import { GET } from "./route";

// connection() 只在 Next 请求上下文里有意义，单测里直接放行。
vi.mock("next/server", () => ({ connection: async () => {} }));
afterAll(() => pool.end());

describe("GET /api/health", () => {
  test("200 and nothing but a status flag when the database answers", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("503 without leaking the error when the database does not answer", async () => {
    const { db } = await import("@/lib/db");
    const spy = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: "error" });
    expect(text).not.toContain("10.0.0.5");
    spy.mockRestore();
    log.mockRestore();
  });
});
