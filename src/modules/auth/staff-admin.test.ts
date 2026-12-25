import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createBranch } from "@/modules/branches";
import { loginFailures, staffSessions, staffUsers } from "./schema";
import { createStaff, login, validateSession } from "./service";
import { createStaffAccount, listStaff, resetStaffPassword, setStaffAccountActive, updateStaffAccount } from "./staff-admin";

// 测试库在各测试文件间共享：邮箱带随机后缀，结束时只删自己建的数据。
// 「最后一个总部管理员」是按品牌数的，而其他测试文件会同时建 / 删品牌 1 的总部管理员，
// 所以这类测试用一个独立的品牌（9001）直接插入账号：service 从操作者的账号里读品牌。
const run = Math.random().toString(36).slice(2, 8);
const email = (name: string) => `${name}-${run}@staffadmin.test`;
const PASSWORD = "a-long-test-password";
const NEW_PASSWORD = "another-long-password";
const TEST_BRAND = 9001;
const ids: number[] = [];
let branchA: number;
let branchB: number;
let admin: number, managerA: number, managerB: number, staffA: number, outsider: number;
const ANON = { id: 0 };
const forbidden = { ok: false, error: "forbidden" };

async function person(name: string, role: "hq_admin" | "branch_manager" | "branch_staff", branchId: number | null) {
  const s = await createStaff({ email: email(name), name, password: PASSWORD, role, branchId });
  ids.push(s.id);
  return s.id;
}

/** 在测试品牌里直接插入一个总部管理员（不经过 createStaff，它固定写品牌 1）。 */
async function brandAdmin(name: string, isActive = true) {
  const [row] = await db
    .insert(staffUsers)
    .values({ brandId: TEST_BRAND, email: email(name), name, passwordHash: "x", role: "hq_admin", branchId: null, isActive })
    .returning({ id: staffUsers.id });
  ids.push(row!.id);
  return row!.id;
}

const rowOf = async (id: number) => (await db.select().from(staffUsers).where(eq(staffUsers.id, id)))[0]!;
const activeAdmins = async () =>
  (await db.select({ id: staffUsers.id }).from(staffUsers).where(and(eq(staffUsers.brandId, TEST_BRAND), eq(staffUsers.role, "hq_admin"), eq(staffUsers.isActive, true)))).length;

beforeAll(async () => {
  branchA = (await createBranch({ slug: `sa-a-${run}`, name: { en: "Staff admin A", zh: "员工管理 A" } })).id;
  branchB = (await createBranch({ slug: `sa-b-${run}`, name: { en: "Staff admin B" } })).id;
  admin = await person("admin", "hq_admin", null);
  managerA = await person("managerA", "branch_manager", branchA);
  managerB = await person("managerB", "branch_manager", branchB);
  staffA = await person("staffA", "branch_staff", branchA);
  outsider = await person("outsiderB", "branch_staff", branchB);
});

afterAll(async () => {
  await db.delete(staffUsers).where(inArray(staffUsers.id, ids)); // 会话随账号级联删除
  await db.delete(staffUsers).where(and(eq(staffUsers.brandId, TEST_BRAND)));
  await db.delete(loginFailures).where(inArray(loginFailures.email, [email("victim"), email("reset")]));
  await pool.end();
});

const create = (actor: number | { id: number }, name: string, role: "hq_admin" | "branch_manager" | "branch_staff", branchId: number | null) =>
  createStaffAccount(typeof actor === "number" ? { id: actor } : actor, { email: email(name), name, password: PASSWORD, role, branchId });
const created = async (r: Awaited<ReturnType<typeof create>>) => {
  if (r.ok && "id" in r) ids.push(r.id);
  return r;
};

describe("permission matrix", () => {
  test("hq_admin manages everyone", async () => {
    const hq = await created(await create(admin, "m-admin2", "hq_admin", null));
    const mgr = await created(await create(admin, "m-mgrB", "branch_manager", branchB));
    const stf = await created(await create(admin, "m-stfA", "branch_staff", branchA));
    expect([hq.ok, mgr.ok, stf.ok]).toEqual([true, true, true]);
    if (!stf.ok || !("id" in stf)) throw new Error("create failed");

    expect(await updateStaffAccount({ id: admin }, stf.id, { name: "Renamed", role: "branch_manager", branchId: branchB, locale: "zh" })).toEqual({ ok: true });
    const row = await rowOf(stf.id);
    expect([row.name, row.role, row.branchId, row.locale]).toEqual(["Renamed", "branch_manager", branchB, "zh"]);
    expect(await setStaffAccountActive({ id: admin }, stf.id, false)).toEqual({ ok: true });
    expect(await resetStaffPassword({ id: admin }, stf.id, NEW_PASSWORD)).toEqual({ ok: true });
  });

  test("branch_manager manages only branch_staff of their own branch", async () => {
    const own = await created(await create(managerA, "mm-own", "branch_staff", branchA));
    expect(own.ok).toBe(true);
    if (!own.ok || !("id" in own)) throw new Error("create failed");

    // 建什么都得是「本店员工」
    expect(await create(managerA, "mm-mgr", "branch_manager", branchA)).toEqual(forbidden);
    expect(await create(managerA, "mm-other", "branch_staff", branchB)).toEqual(forbidden);
    expect(await create(managerA, "mm-hq", "hq_admin", null)).toEqual(forbidden);
    expect(await create(managerA, "mm-nobranch", "branch_staff", null)).toEqual({ ok: false, error: "invalid" });

    // 本店员工：改、停用、启用、重置密码都行
    expect(await updateStaffAccount({ id: managerA }, own.id, { name: "Own renamed", role: "branch_staff", branchId: branchA, locale: "en" })).toEqual({ ok: true });
    expect(await setStaffAccountActive({ id: managerA }, own.id, false)).toEqual({ ok: true });
    expect(await setStaffAccountActive({ id: managerA }, own.id, true)).toEqual({ ok: true });
    expect(await resetStaffPassword({ id: managerA }, own.id, NEW_PASSWORD)).toEqual({ ok: true });

    // 别的人一律不行：别店员工、别店经理、总部管理员、自己、本店另一个经理级以上的账号
    for (const target of [outsider, managerB, admin, managerA]) {
      expect(await updateStaffAccount({ id: managerA }, target, { name: "x", role: "branch_staff", branchId: branchA, locale: "en" }), `update ${target}`).toEqual(forbidden);
      expect(await setStaffAccountActive({ id: managerA }, target, false), `disable ${target}`).toEqual(forbidden);
      expect(await resetStaffPassword({ id: managerA }, target, NEW_PASSWORD), `reset ${target}`).toEqual(forbidden);
    }
    expect((await rowOf(outsider)).isActive).toBe(true);
    expect((await rowOf(managerA)).isActive).toBe(true);
  });

  test("a manager of another branch has no power over this branch", async () => {
    expect(await updateStaffAccount({ id: managerB }, staffA, { name: "x", role: "branch_staff", branchId: branchB, locale: "en" })).toEqual(forbidden);
    expect(await setStaffAccountActive({ id: managerB }, staffA, false)).toEqual(forbidden);
    expect(await resetStaffPassword({ id: managerB }, staffA, NEW_PASSWORD)).toEqual(forbidden);
    expect(await create(managerB, "x-b-into-a", "branch_staff", branchA)).toEqual(forbidden);
    expect((await rowOf(staffA)).isActive).toBe(true);
  });

  test("branch_staff and anonymous (unknown id) can do nothing and see nothing", async () => {
    for (const actor of [{ id: staffA }, ANON]) {
      expect(await create(actor, "n-new", "branch_staff", branchA)).toEqual(forbidden);
      expect(await updateStaffAccount(actor, outsider, { name: "x", role: "branch_staff", branchId: branchB, locale: "en" })).toEqual(forbidden);
      expect(await setStaffAccountActive(actor, outsider, false)).toEqual(forbidden);
      expect(await resetStaffPassword(actor, outsider, NEW_PASSWORD)).toEqual(forbidden);
      expect(await listStaff(actor)).toEqual([]);
    }
    expect((await rowOf(outsider)).isActive).toBe(true);
  });

  test("a manager cannot escalate with crafted input: role, branch or both", async () => {
    const victim = await created(await create(managerA, "esc", "branch_staff", branchA));
    if (!victim.ok || !("id" in victim)) throw new Error("create failed");
    const crafted = [
      { name: "e", role: "branch_manager", branchId: branchA, locale: "en" },
      { name: "e", role: "hq_admin", branchId: null, locale: "en" },
      { name: "e", role: "branch_staff", branchId: branchB, locale: "en" }, // 转到别的门店
      { name: "e", role: "branch_manager", branchId: branchB, locale: "en" },
      { name: "e", role: "hq_admin", branchId: branchA, locale: "en" }, // 不合法的组合
    ];
    for (const input of crafted) expect((await updateStaffAccount({ id: managerA }, victim.id, input)).ok, JSON.stringify(input)).toBe(false);
    const row = await rowOf(victim.id);
    expect([row.role, row.branchId, row.name]).toEqual(["branch_staff", branchA, "esc"]);
  });

  test("lists are scoped: a manager sees only their branch; canManage flags follow the matrix", async () => {
    const forManager = await listStaff({ id: managerA });
    expect(forManager.length).toBeGreaterThan(0);
    expect(forManager.every((a) => a.branchId === branchA)).toBe(true);
    expect(forManager.find((a) => a.id === staffA)).toMatchObject({ canManage: true, isSelf: false });
    expect(forManager.find((a) => a.id === managerA)).toMatchObject({ canManage: false, isSelf: true });
    expect(await listStaff({ id: managerA }, { branchId: branchB })).toEqual([]); // 想看别店：什么都没有

    const forAdmin = await listStaff({ id: admin });
    expect(forAdmin.find((a) => a.id === outsider)?.branchName).toMatchObject({ en: "Staff admin B" });
    expect(forAdmin.find((a) => a.id === admin)).toMatchObject({ branchName: null, isSelf: true, canManage: true });
    expect((await listStaff({ id: admin }, { branchId: branchA })).every((a) => a.branchId === branchA)).toBe(true);
  });

  test("results and lists never contain the password or its hash", async () => {
    const r = await created(await create(admin, "secret", "branch_staff", branchA));
    const list = await listStaff({ id: admin });
    const text = JSON.stringify([r, await resetStaffPassword({ id: admin }, staffA, NEW_PASSWORD), list]);
    expect(text).not.toContain("scrypt");
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(NEW_PASSWORD);
    expect(text.toLowerCase()).not.toContain("passwordhash");
  });
});

describe("account rules", () => {
  test("duplicate email (any case / padding) is refused with a friendly code", async () => {
    expect((await created(await create(admin, "dup", "branch_staff", branchA))).ok).toBe(true);
    const again = await createStaffAccount({ id: admin }, { email: `  ${email("dup").toUpperCase()} `, name: "Dup 2", password: PASSWORD, role: "branch_staff", branchId: branchA });
    expect(again).toEqual({ ok: false, error: "email_taken" });
    // 经理建同一个邮箱，同样只得到「已存在」，不会建出第二个账号
    expect(await create(managerA, "dup", "branch_staff", branchA)).toEqual({ ok: false, error: "email_taken" });
    expect(await db.select().from(staffUsers).where(eq(staffUsers.email, email("dup")))).toHaveLength(1);
  });

  test("invalid input and unknown branch are refused", async () => {
    expect(await createStaffAccount({ id: admin }, { email: "not-an-email", name: "x", password: PASSWORD, role: "branch_staff", branchId: branchA })).toEqual({ ok: false, error: "invalid" });
    expect(await createStaffAccount({ id: admin }, { email: email("short"), name: "x", password: "short", role: "branch_staff", branchId: branchA })).toEqual({ ok: false, error: "invalid" });
    expect(await createStaffAccount({ id: admin }, { email: email("longpw"), name: "x", password: "p".repeat(129), role: "branch_staff", branchId: branchA })).toEqual({ ok: false, error: "invalid" });
    expect(await create(admin, "ghost-branch", "branch_staff", 2_000_000_000)).toEqual({ ok: false, error: "branch_not_found" });
    expect(await updateStaffAccount({ id: admin }, 2_000_000_000, { name: "x", role: "hq_admin", branchId: null, locale: "en" })).toEqual({ ok: false, error: "not_found" });
    expect(await updateStaffAccount({ id: admin }, staffA, { name: " ", role: "branch_staff", branchId: branchA, locale: "en" })).toEqual({ ok: false, error: "invalid" });
    expect(await updateStaffAccount({ id: admin }, staffA, { name: "x", role: "branch_staff", branchId: branchA, locale: "fr" })).toEqual({ ok: false, error: "invalid" });
    expect(await resetStaffPassword({ id: admin }, staffA, "short")).toEqual({ ok: false, error: "invalid" });
    expect(await resetStaffPassword({ id: admin }, staffA, "p".repeat(129))).toEqual({ ok: false, error: "invalid" });
  });

  test("nobody can disable or demote themselves; renaming yourself is fine", async () => {
    const me = await person("selfie", "hq_admin", null);
    expect(await setStaffAccountActive({ id: me }, me, false)).toEqual({ ok: false, error: "self" });
    expect(await updateStaffAccount({ id: me }, me, { name: "Selfie", role: "branch_manager", branchId: branchA, locale: "en" })).toEqual({ ok: false, error: "self" });
    expect(await updateStaffAccount({ id: me }, me, { name: "Selfie 2", role: "hq_admin", branchId: null, locale: "zh" })).toEqual({ ok: true });
    const row = await rowOf(me);
    expect([row.isActive, row.role, row.name, row.locale]).toEqual([true, "hq_admin", "Selfie 2", "zh"]);
  });

  test("the last active hq_admin cannot be disabled or demoted, by a disabled actor or by themselves", async () => {
    const p = await brandAdmin("last-p");
    const q = await brandAdmin("last-q");
    expect(await setStaffAccountActive({ id: p }, q, false)).toEqual({ ok: true }); // q 停用，p 成了最后一个
    // q 被停用前发出的请求（操作者对象已过期）：想把最后一个管理员停用 / 降级
    expect(await setStaffAccountActive({ id: q }, p, false)).toEqual(forbidden);
    expect(await updateStaffAccount({ id: q }, p, { name: "p", role: "branch_manager", branchId: branchA, locale: "en" })).toEqual(forbidden);
    expect(await setStaffAccountActive({ id: p }, p, false)).toEqual({ ok: false, error: "self" });
    expect(await activeAdmins()).toBe(1);
    // 再启用一个以后，才可以降级
    expect(await setStaffAccountActive({ id: p }, q, true)).toEqual({ ok: true });
    expect(await updateStaffAccount({ id: q }, p, { name: "p", role: "branch_manager", branchId: branchA, locale: "en" })).toEqual({ ok: true });
    expect(await activeAdmins()).toBe(1);
  });

  test("disabled admins don't count; a disabled last-active-admin target is allowed to be demoted", async () => {
    const p = await brandAdmin("dis-p");
    const q = await brandAdmin("dis-q", false); // 已停用
    const r = await brandAdmin("dis-r");
    // r 想停用 p：此时只有 p、r 两个启用的，p 之外还有 r → 可以
    expect(await setStaffAccountActive({ id: r }, p, false)).toEqual({ ok: true });
    // q 本来就是停用的，降级它不影响「还剩谁」
    expect(await updateStaffAccount({ id: r }, q, { name: "q", role: "branch_staff", branchId: branchA, locale: "en" })).toEqual({ ok: true });
    expect(await activeAdmins()).toBeGreaterThanOrEqual(1);
  });

  test("a disabled admin's in-flight request can do nothing and sees no list", async () => {
    // 请求过了 requireRole 之后账号才被停用：service 拿到的就是一个停用账号的 id。
    const gone = await person("gone", "hq_admin", null);
    const victim = await person("gone-victim", "branch_staff", branchA);
    expect(await setStaffAccountActive({ id: admin }, gone, false)).toEqual({ ok: true });

    expect(await created(await create(gone, "backdoor", "hq_admin", null))).toEqual(forbidden);
    expect(await resetStaffPassword({ id: gone }, victim, NEW_PASSWORD)).toEqual(forbidden);
    expect(await updateStaffAccount({ id: gone }, victim, { name: "x", role: "hq_admin", branchId: null, locale: "en" })).toEqual(forbidden);
    expect(await setStaffAccountActive({ id: gone }, victim, false)).toEqual(forbidden);
    expect(await listStaff({ id: gone })).toEqual([]);
    expect(await rowOf(victim)).toMatchObject({ role: "branch_staff", isActive: true });
  });

  test("a stale edit panel cannot overwrite someone else's change; signing in does not count as one", async () => {
    const id = await person("stale", "branch_manager", branchA);
    const opened = { name: "stale", role: "branch_manager", branchId: branchA, locale: "en" } as const;
    expect((await login(email("stale"), PASSWORD, "10.5.7.1")).ok).toBe(true); // 刷新了 lastLoginAt / updatedAt

    expect(await updateStaffAccount({ id: admin }, id, { ...opened, role: "branch_staff", opened })).toEqual({ ok: true }); // 一位管理员降级
    expect(await updateStaffAccount({ id: admin }, id, { ...opened, name: "Renamed", opened })).toEqual({ ok: false, error: "changed" }); // 旧面板改名
    expect(await rowOf(id)).toMatchObject({ name: "stale", role: "branch_staff" });

    // 总部账号的门店是 null，也要比得上
    const hq = await person("stale-hq", "hq_admin", null);
    const same = { name: "stale-hq", role: "hq_admin", branchId: null, locale: "en" } as const;
    expect(await updateStaffAccount({ id: admin }, hq, { ...same, name: "Renamed HQ", opened: same })).toEqual({ ok: true });
  });

  test("two admins disabling each other at the same time: exactly one succeeds, one stays active", async () => {
    for (let i = 0; i < 6; i++) {
      await db.delete(staffUsers).where(eq(staffUsers.brandId, TEST_BRAND));
      const p = await brandAdmin(`race-p${i}`);
      const q = await brandAdmin(`race-q${i}`);
      const results = await Promise.all([setStaffAccountActive({ id: p }, q, false), setStaffAccountActive({ id: q }, p, false)]);
      expect(results.filter((r) => r.ok), `round ${i}`).toHaveLength(1);
      expect(await activeAdmins(), `round ${i}`).toBe(1);
    }
  });

  test("two admins demoting each other at the same time, and a ring of three: at least one stays active", async () => {
    await db.delete(staffUsers).where(eq(staffUsers.brandId, TEST_BRAND));
    const [p, q] = [await brandAdmin("demote-p"), await brandAdmin("demote-q")];
    const demote = (actor: number, target: number) => updateStaffAccount({ id: actor }, target, { name: "d", role: "branch_manager", branchId: branchA, locale: "en" });
    const results = await Promise.all([demote(p, q), demote(q, p)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await activeAdmins()).toBe(1);

    await db.delete(staffUsers).where(eq(staffUsers.brandId, TEST_BRAND));
    const [a, b, c] = [await brandAdmin("ring-a"), await brandAdmin("ring-b"), await brandAdmin("ring-c")];
    await Promise.all([setStaffAccountActive({ id: a }, b, false), setStaffAccountActive({ id: b }, c, false), setStaffAccountActive({ id: c }, a, false)]);
    expect(await activeAdmins()).toBeGreaterThanOrEqual(1);
  });
});

describe("sessions and passwords", () => {
  const ip = (n: number) => `10.${n}.7.${run.length}`;
  const signIn = async (name: string, password = PASSWORD, n = 1) => login(email(name), password, ip(n));

  test("disabling kills every session at once, blocks login, and enabling allows a fresh login", async () => {
    const id = await person("victim", "branch_staff", branchA);
    const a = await signIn("victim");
    const b = await signIn("victim");
    if (!a.ok || !b.ok) throw new Error("login failed");
    expect(await db.select().from(staffSessions).where(eq(staffSessions.staffId, id))).toHaveLength(2);

    expect(await setStaffAccountActive({ id: managerA }, id, false)).toEqual({ ok: true });
    expect(await db.select().from(staffSessions).where(eq(staffSessions.staffId, id))).toEqual([]);
    expect(await validateSession(a.token)).toBeNull();
    expect(await validateSession(b.token)).toBeNull();
    expect(await signIn("victim")).toEqual({ ok: false, reason: "invalid_credentials" });

    expect(await setStaffAccountActive({ id: managerA }, id, true)).toEqual({ ok: true });
    expect((await signIn("victim")).ok).toBe(true);
  });

  test("password reset kills sessions, the old password stops working and the new one works", async () => {
    const id = await person("reset", "branch_staff", branchA);
    const before = await signIn("reset", PASSWORD, 2);
    if (!before.ok) throw new Error("login failed");

    expect(await resetStaffPassword({ id: managerA }, id, NEW_PASSWORD)).toEqual({ ok: true });
    expect(await validateSession(before.token)).toBeNull();
    expect(await signIn("reset", PASSWORD, 2)).toEqual({ ok: false, reason: "invalid_credentials" });
    expect((await signIn("reset", NEW_PASSWORD, 2)).ok).toBe(true);
    const [row] = await db.select({ h: staffUsers.passwordHash }).from(staffUsers).where(eq(staffUsers.id, id));
    expect(row?.h).not.toContain(NEW_PASSWORD);
  });

  // 模拟「旧密码刚校验完，重置 / 停用正在提交」：事务里先改好员工行但不提交，登录读到的还是旧行。
  test.each([
    ["overlap-reset", { passwordHash: "x" }],
    ["overlap-disable", { isActive: false }],
  ])("a login that overlaps a change still being committed gets no session: %s", async (name, change) => {
    const id = await person(name, "branch_staff", branchA);
    // 登录要在事务回调外面发起：在里面发起会被 test-tx-guard 当成「事务里又要连接」。
    const written = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const writing = db.transaction(async (tx) => {
      await tx.update(staffUsers).set(change).where(eq(staffUsers.id, id));
      await tx.delete(staffSessions).where(eq(staffSessions.staffId, id));
      written.resolve();
      await commit.promise;
    });
    await written.promise;
    const pending = signIn(name, PASSWORD, 4);
    await new Promise((r) => setTimeout(r, 1500));
    commit.resolve();
    await writing;
    expect(await pending).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(await db.select().from(staffSessions).where(eq(staffSessions.staffId, id))).toEqual([]);
  });

  test("an admin may reset their own password; their own sessions end too", async () => {
    const id = await person("selfreset", "hq_admin", null);
    const s = await signIn("selfreset", PASSWORD, 3);
    if (!s.ok) throw new Error("login failed");
    expect(await resetStaffPassword({ id }, id, NEW_PASSWORD)).toEqual({ ok: true });
    expect(await validateSession(s.token)).toBeNull();
    expect((await signIn("selfreset", NEW_PASSWORD, 3)).ok).toBe(true);
  });
});
