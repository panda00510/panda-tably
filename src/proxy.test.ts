import { inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createStaff, SESSION_COOKIE } from "@/modules/auth";
import { createBranch } from "@/modules/branches";
// 测试里直接读写 auth 的表来造会话；业务代码不允许这样跨模块。
import { staffUsers } from "@/modules/auth/schema"; // eslint-disable-line no-restricted-imports
import { login } from "@/modules/auth/service"; // eslint-disable-line no-restricted-imports
import proxy from "./proxy";

// 验收：越权访问必须拿到真实的 HTTP 403（而不是 200 + 错误页），未登录要被送去登录页。
// 403 分两步：proxy 把越权请求改写到 /[locale]/forbidden（这里测），该页调用 forbidden() 给出 403
// （forbidden/page.test.ts 测）。真实服务器上的状态码在生产构建上用 curl 验过，见 TASKS.md。
const run = Math.random().toString(36).slice(2, 8);
const PASSWORD = "a-long-test-password";
const tokens: Record<"admin" | "manager" | "staff", string> = { admin: "", manager: "", staff: "" };
let ownBranch: number;
let otherBranch: number;
const staffIds: number[] = [];

beforeAll(async () => {
  ownBranch = (await createBranch({ slug: `proxy-own-${run}`, name: { en: "Own" } })).id;
  otherBranch = (await createBranch({ slug: `proxy-other-${run}`, name: { en: "Other" } })).id;
  const people = [
    ["admin", "hq_admin", null],
    ["manager", "branch_manager", ownBranch],
    ["staff", "branch_staff", ownBranch],
  ] as const;
  for (const [key, role, branchId] of people) {
    const email = `${key}-${run}@proxy.test`;
    const s = await createStaff({ email, name: key, password: PASSWORD, role, branchId });
    staffIds.push(s.id);
    const result = await login(email, PASSWORD, `192.0.2.${staffIds.length}`);
    if (!result.ok) throw new Error("login failed in setup");
    tokens[key] = result.token;
  }
});

afterAll(async () => {
  await db.delete(staffUsers).where(inArray(staffUsers.id, staffIds));
  await pool.end();
});

function request(path: string, opts: { token?: string; lang?: string } = {}) {
  const headers: Record<string, string> = { "accept-language": opts.lang ?? "en" };
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
}

const rewriteOf = (res: Response) => new URL(res.headers.get("x-middleware-rewrite") ?? "http://x/").pathname;

describe("staff routes", () => {
  test("branch staff opening another branch gets a real 403", async () => {
    const res = await request(`/branch/${otherBranch}`, { token: tokens.staff });
    expect(rewriteOf(res)).toBe("/en/forbidden");
  });

  test("the 403 page follows the visitor's language", async () => {
    const res = await request(`/branch/${otherBranch}`, { token: tokens.staff, lang: "zh-CN" });
    expect(rewriteOf(res)).toBe("/zh/forbidden");
  });

  test("sub-pages of another branch are blocked too", async () => {
    const res = await request(`/branch/${otherBranch}/tables`, { token: tokens.manager });
    expect(rewriteOf(res)).toBe("/en/forbidden");
  });

  test("branch roles cannot open HQ", async () => {
    expect(rewriteOf(await request("/hq", { token: tokens.manager }))).toBe("/en/forbidden");
    expect(rewriteOf(await request("/hq", { token: tokens.staff }))).toBe("/en/forbidden");
  });

  test("own branch and HQ admin pass through to the page", async () => {
    const own = await request(`/branch/${ownBranch}`, { token: tokens.staff });
    expect(own.status).toBe(200);
    expect(rewriteOf(own)).toBe(`/en/branch/${ownBranch}`);

    expect(rewriteOf(await request("/hq", { token: tokens.admin }))).toBe("/en/hq");
    expect(rewriteOf(await request(`/branch/${otherBranch}`, { token: tokens.admin }))).toBe(`/en/branch/${otherBranch}`);
  });

  test("signed-out visitors are sent to login with a return path", async () => {
    const res = await request(`/branch/${ownBranch}?view=floor`);
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe(`/branch/${ownBranch}?view=floor`);
  });

  test("a forged or expired cookie counts as signed out and gets cleared", async () => {
    const res = await request("/hq", { token: "forged-token" });
    expect(res.status).toBe(307);
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${SESSION_COOKIE}=;`));
  });

  test("signed-in staff visiting /login go to their workspace", async () => {
    const res = await request("/login", { token: tokens.manager });
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe(`/branch/${ownBranch}`);
  });
});

test("guest pages pass straight through without a session check", async () => {
  const res = await request("/", { token: "forged-token" });
  expect(res.status).toBe(200);
  expect(res.headers.get("set-cookie") ?? "").not.toContain(SESSION_COOKIE);
});

describe("database unavailable", () => {
  test("lets the request through to the page (which checks again) instead of a bare 500, and keeps the cookie", async () => {
    const down = vi.spyOn(db, "select").mockImplementationOnce(() => {
      throw new Error("connect ECONNREFUSED");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request("/hq", { token: tokens.admin });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toContain("/en/hq");
    expect(res.headers.get("set-cookie") ?? "").not.toContain(SESSION_COOKIE);
    expect(log).toHaveBeenCalled();
    down.mockRestore();
    log.mockRestore();
  });
});
