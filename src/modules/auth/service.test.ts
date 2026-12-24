import { createHash } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createBranch } from "@/modules/branches";
import { loginFailures, staffSessions, staffUsers } from "./schema";
import { createStaff, login, logout, purgeExpiredSessions, setStaffActive, setStaffLocale, validateSession } from "./service";

// 测试库在各测试文件间共享：邮箱、slug、IP 都带随机后缀，结束时只删自己建的数据。
const run = Math.random().toString(36).slice(2, 8);
const email = (name: string) => `${name}-${run}@auth.test`;
const ip = (n: number) => `10.${n}.0.${run.length}`;
const PASSWORD = "a-long-test-password";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
// 直接写失败记录：凑几十次真登录要算几十遍密码哈希。
const addFailures = (address: string, from: string, n: number) =>
  db.insert(loginFailures).values(Array.from({ length: n }, () => ({ email: address, ip: from })));
const staffIds: number[] = [];
let branchId: number;

async function newStaff(name: string, overrides: Partial<Parameters<typeof createStaff>[0]> = {}) {
  const staff = await createStaff({
    email: email(name),
    name,
    password: PASSWORD,
    role: "branch_staff",
    branchId,
    ...overrides,
  });
  staffIds.push(staff.id);
  return staff;
}

beforeAll(async () => {
  branchId = (await createBranch({ slug: `auth-${run}`, name: { en: "Auth test" } })).id;
});

afterAll(async () => {
  if (staffIds.length) await db.delete(staffUsers).where(inArray(staffUsers.id, staffIds));
  await db.delete(loginFailures).where(like(loginFailures.email, `%-${run}@auth.test`));
  await pool.end(); // 门店随测试库保留（有员工引用的门店不能删，且不影响其他测试）
});

describe("createStaff", () => {
  test("normalizes email and rejects duplicates case-insensitively", async () => {
    const s = await newStaff("dup");
    expect(s.email).toBe(email("dup"));
    await expect(newStaff("DUP-ignored", { email: `  ${email("dup").toUpperCase()} ` })).rejects.toThrow();
  });

  test("role and branch must agree", async () => {
    await expect(newStaff("hq-with-branch", { role: "hq_admin", branchId })).rejects.toBeInstanceOf(ZodError);
    await expect(newStaff("staff-no-branch", { role: "branch_staff", branchId: null })).rejects.toBeInstanceOf(ZodError);
    const admin = await newStaff("hq", { role: "hq_admin", branchId: null });
    expect(admin.branchId).toBeNull();
  });

  test("short passwords are refused and the hash is never the plain password", async () => {
    await expect(newStaff("short", { password: "short" })).rejects.toBeInstanceOf(ZodError);
    const s = await newStaff("hashed");
    const [row] = await db.select().from(staffUsers).where(eq(staffUsers.id, s.id));
    expect(row?.passwordHash).not.toContain(PASSWORD);
  });
});

describe("login and sessions", () => {
  test("correct password signs in; the database stores only the token's hash", async () => {
    await newStaff("ok");
    const result = await login(` ${email("ok").toUpperCase()} `, PASSWORD, ip(1));
    if (!result.ok) throw new Error("expected login to succeed");

    const sessions = await db.select().from(staffSessions).where(eq(staffSessions.staffId, result.staff.id));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(createHash("sha256").update(result.token).digest("hex"));
    expect(sessions[0]?.tokenHash).not.toBe(result.token);

    const session = await validateSession(result.token);
    expect(session?.staff.email).toBe(email("ok"));
    expect(session?.renewedUntil).toBeNull(); // 刚登录，不需要续期
  });

  test("wrong password and unknown email fail the same way", async () => {
    await newStaff("wrong");
    expect(await login(email("wrong"), "not-the-password", ip(2))).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(await login(email("nobody"), PASSWORD, ip(2))).toEqual({ ok: false, reason: "invalid_credentials" });
  });

  test("5 failures lock only that email from that IP, and signing in elsewhere keeps them", async () => {
    await newStaff("limit");
    const [attacker, owner] = [`x-${run}`, `y-${run}`];
    for (let i = 0; i < 5; i++) await login(email("limit"), "wrong-password", attacker);
    expect(await login(email("limit"), PASSWORD, attacker)).toEqual({ ok: false, reason: "rate_limited" });
    expect((await login(email("limit"), PASSWORD, owner)).ok).toBe(true);
    expect(await login(email("limit"), PASSWORD, attacker)).toEqual({ ok: false, reason: "rate_limited" });
  });

  test("30 failures for one email block it from any IP", async () => {
    await newStaff("total");
    for (let n = 0; n < 6; n++) await addFailures(email("total"), `total${n}-${run}`, n === 0 ? 4 : 5); // 共 29 次
    expect((await login(email("total"), PASSWORD, `fresh-${run}`)).ok).toBe(true);
    await addFailures(email("total"), `total0-${run}`, 1);
    expect(await login(email("total"), PASSWORD, `fresh-${run}`)).toEqual({ ok: false, reason: "rate_limited" });
  });

  test("20 failures from one IP block other emails, but an unknown IP is not shared like that", async () => {
    await newStaff("noip");
    const known = `shared-${run}`;
    for (let n = 0; n < 20; n++) {
      await addFailures(email(`other${n}`), known, 1);
      await addFailures(email(`other${n}`), "unknown", 1);
    }
    expect(await login(email("noip"), PASSWORD, known)).toEqual({ ok: false, reason: "rate_limited" });
    expect((await login(email("noip"), PASSWORD, undefined)).ok).toBe(true);
    // 没有 IP 时，同一邮箱仍然是 5 次
    for (let i = 0; i < 5; i++) await login(email("noip"), "wrong-password", undefined);
    expect(await login(email("noip"), PASSWORD, undefined)).toEqual({ ok: false, reason: "rate_limited" });
  });

  test("a successful login clears earlier failures", async () => {
    await newStaff("reset");
    for (let i = 0; i < 4; i++) await login(email("reset"), "wrong-password", ip(5));
    expect((await login(email("reset"), PASSWORD, ip(5))).ok).toBe(true);
    for (let i = 0; i < 4; i++) await login(email("reset"), "wrong-password", ip(5));
    expect((await login(email("reset"), PASSWORD, ip(5))).ok).toBe(true);
  });

  test("logout kills the session", async () => {
    await newStaff("logout");
    const result = await login(email("logout"), PASSWORD, ip(6));
    if (!result.ok) throw new Error("expected login to succeed");
    await logout(result.token);
    expect(await validateSession(result.token)).toBeNull();
  });

  test("deactivating staff kills their sessions and blocks new logins", async () => {
    const s = await newStaff("deactivate");
    const result = await login(email("deactivate"), PASSWORD, ip(7));
    if (!result.ok) throw new Error("expected login to succeed");
    await setStaffActive(s.id, false);
    expect(await validateSession(result.token)).toBeNull();
    expect(await login(email("deactivate"), PASSWORD, ip(7))).toEqual({ ok: false, reason: "invalid_credentials" });
  });

  test("expired sessions are rejected and removed; nearly-expired ones are renewed", async () => {
    await newStaff("expiry");
    const a = await login(email("expiry"), PASSWORD, ip(8));
    const b = await login(email("expiry"), PASSWORD, ip(8));
    if (!a.ok || !b.ok) throw new Error("expected login to succeed");

    await db.update(staffSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(staffSessions.tokenHash, hash(a.token)));
    expect(await validateSession(a.token)).toBeNull();
    expect(await db.select().from(staffSessions).where(eq(staffSessions.tokenHash, hash(a.token)))).toEqual([]);

    await db
      .update(staffSessions)
      .set({ expiresAt: new Date(Date.now() + 60 * 60 * 1000) })
      .where(eq(staffSessions.tokenHash, hash(b.token)));
    const renewed = await validateSession(b.token);
    expect(renewed?.renewedUntil?.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
  });

  test("purging removes expired sessions and keeps valid ones", async () => {
    const s = await newStaff("purge");
    const a = await login(email("purge"), PASSWORD, ip(9));
    const b = await login(email("purge"), PASSWORD, ip(9));
    if (!a.ok || !b.ok) throw new Error("expected login to succeed");
    await db.update(staffSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(staffSessions.tokenHash, hash(a.token)));

    await purgeExpiredSessions();

    const left = await db.select().from(staffSessions).where(eq(staffSessions.staffId, s.id));
    expect(left.map((r) => r.tokenHash)).toEqual([hash(b.token)]);
  });

  test("garbage tokens are simply invalid", async () => {
    expect(await validateSession("not-a-real-token")).toBeNull();
  });
});

test("language preference is saved; unsupported languages are refused", async () => {
  const s = await newStaff("locale");
  await setStaffLocale(s.id, "zh");
  const [row] = await db.select().from(staffUsers).where(eq(staffUsers.id, s.id));
  expect(row?.locale).toBe("zh");
  await expect(setStaffLocale(s.id, "fr")).rejects.toBeInstanceOf(ZodError);
});

describe("login rate limit under parallel attempts", () => {
  test("a burst cannot get more than 5 password checks for one account", async () => {
    await newStaff("burst");
    const address = `burst-${run}`; // 每次运行独有：按 IP 的计数会留 15 分钟，和别的用例、上一次运行分开
    const results = await Promise.all(Array.from({ length: 20 }, () => login(email("burst"), "wrong-password", address)));
    expect(results.filter((r) => !r.ok && r.reason === "invalid_credentials").length).toBeLessThanOrEqual(5);
    // 被挡下的不累计
    const rows = await db.select().from(loginFailures).where(eq(loginFailures.email, email("burst")));
    expect(rows.length).toBeLessThanOrEqual(5);
    await db.delete(loginFailures).where(eq(loginFailures.email, email("burst")));
  });
});
