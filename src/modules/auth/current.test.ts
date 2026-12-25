import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { getCurrentStaff, requireStaff } from "./current";
import { staffSessions, staffUsers } from "./schema";
import { createStaff, login, SESSION_COOKIE } from "./service";

// 接口（/api）不经过 proxy：续期时的 cookie 只能在 getCurrentStaff 里写。
const jar = vi.hoisted(() => ({ token: "", set: vi.fn(), referer: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: jar.token }), set: jar.set }),
  headers: async () => new Headers(jar.referer === null ? {} : { referer: jar.referer }),
}));

const suffix = Math.random().toString(36).slice(2, 8);
const DAY_MS = 86_400_000;
let staffId = 0;

beforeAll(async () => {
  const email = `cur-${suffix}@panda.test`;
  const password = `pw-${suffix}-${suffix}`;
  staffId = (await createStaff({ email, name: "Current", password, role: "hq_admin" })).id;
  const r = await login(email, password, `test-${suffix}`);
  if (!r.ok) throw new Error(r.reason);
  jar.token = r.token;
});

beforeEach(() => {
  jar.set.mockReset(); // 带花括号：返回值若是函数，Vitest 会当收尾钩子去调用
});

afterAll(async () => {
  await db.delete(staffUsers).where(eq(staffUsers.id, staffId));
  await pool.end();
});

const expiresIn = (days: number) => db.update(staffSessions).set({ expiresAt: new Date(Date.now() + days * DAY_MS) }).where(eq(staffSessions.staffId, staffId));

describe("getCurrentStaff and the session cookie", () => {
  test("renewing the session writes the cookie back", async () => {
    await expiresIn(1);
    expect(await getCurrentStaff()).toMatchObject({ id: staffId });
    expect(jar.set).toHaveBeenCalledWith(SESSION_COOKIE, jar.token, expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/" }));
    const { expires } = jar.set.mock.calls[0]![2] as { expires: Date };
    expect(expires.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS);
  });

  test("no renewal, no cookie", async () => {
    await expiresIn(6);
    expect(await getCurrentStaff()).toMatchObject({ id: staffId });
    expect(jar.set).not.toHaveBeenCalled();
  });

  test("while a server component renders, the cookie cannot be written: still signed in", async () => {
    await expiresIn(1);
    jar.set.mockImplementation(() => {
      throw new Error("Cookies can only be modified in a Server Action or Route Handler");
    });
    expect(await getCurrentStaff()).toMatchObject({ id: staffId });
    expect(jar.set).toHaveBeenCalledOnce();
  });
});

describe("requireStaff without a valid session", () => {
  test.each([
    [null, "/login"],
    ["not a url", "/login"],
    ["https://shop.test/branch/3/reservations?date=2026-08-01", "/login?next=%2Fbranch%2F3%2Freservations%3Fdate%3D2026-08-01"],
  ])("referer %s: redirects to %s", async (referer, to) => {
    const token = jar.token;
    jar.token = "gone";
    jar.referer = referer;
    try {
      await expect(requireStaff()).rejects.toMatchObject({ digest: expect.stringContaining(`;${to};`) });
    } finally {
      jar.token = token;
      jar.referer = null;
    }
  });
});
