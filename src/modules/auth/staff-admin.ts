import { and, asc, count, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import type { LocalizedText } from "@/i18n/localized-text";
import { dbId, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getBranch, listBranches } from "@/modules/branches";
import { hashPassword } from "./password";
import { canManageStaff, type Actor } from "./policy";
import { staffSessions, staffUsers, STAFF_ROLES, type StaffRole } from "./schema";
import { createStaffSchema } from "./service";

// 员工账号管理（总部 / 分店经理在后台增删改员工）。和 service.ts 里登录用的函数分开。
// 所有函数的第一个参数是「谁在操作」，只取它的 id：角色、门店、品牌每次都从数据库重新读，
// 不信调用方手里可能已过期的对象（刚被降级的人按新角色算，刚被停用的人什么都做不了）。
// 返回值只有错误码，不带密码、哈希，也不记日志。

export type StaffAdminError =
  | "forbidden" // 没有权限管这个账号 / 这样改
  | "not_found"
  | "self" // 不能停用或降级自己
  | "last_admin" // 不能让品牌里一个启用的总部管理员都不剩
  | "email_taken"
  | "branch_not_found"
  | "changed" // 打开编辑面板之后，别人改过这个账号
  | "invalid";
export type StaffAdminResult = { ok: true } | { ok: false; error: StaffAdminError };

const fail = <E extends StaffAdminError>(error: E): { ok: false; error: E } => ({ ok: false, error });

export type StaffAccount = {
  id: number;
  email: string;
  name: string;
  role: StaffRole;
  branchId: number | null;
  branchName: LocalizedText | null;
  locale: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  isSelf: boolean;
  /** 当前操作者能不能改这个账号（界面据此决定显不显示操作按钮；服务端每次操作仍会再判断）。 */
  canManage: boolean;
};

// 所有会改账号的操作串行执行：「最后一个总部管理员」要先数再改，两个人同时各停用对方时，不串行就会都以为对方还在。
// ponytail: 全局一把锁；员工账号改动很少，不需要更细的锁。
const ADMIN_LOCK = sql`select pg_advisory_xact_lock(hashtext('panda-tably:staff-admin'))`;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Me = Actor & { brandId: number };

/** 操作者本人，只认启用中的：请求进行中被停用的账号，从这里起什么都做不了。 */
const activeActor = (id: number) => and(eq(staffUsers.id, id), eq(staffUsers.isActive, true));

async function inAdminTx<T>(actorId: number, fn: (tx: Tx, me: Me) => Promise<T>): Promise<T | { ok: false; error: "forbidden" }> {
  return db.transaction(async (tx) => {
    await tx.execute(ADMIN_LOCK);
    const [me] = await tx
      .select({ id: staffUsers.id, role: staffUsers.role, branchId: staffUsers.branchId, brandId: staffUsers.brandId })
      .from(staffUsers)
      .where(activeActor(actorId));
    if (!me) return fail("forbidden");
    return fn(tx, me);
  });
}

const loadTarget = async (tx: Tx, me: Me, id: number) => {
  const [row] = await tx
    .select({ id: staffUsers.id, role: staffUsers.role, branchId: staffUsers.branchId, isActive: staffUsers.isActive })
    .from(staffUsers)
    .where(and(eq(staffUsers.brandId, me.brandId), eq(staffUsers.id, id)));
  return row;
};

/** 除了 exceptId 之外，品牌里还有没有启用的总部管理员。 */
async function hasOtherActiveAdmin(tx: Tx, me: Me, exceptId: number) {
  const [row] = await tx
    .select({ n: count() })
    .from(staffUsers)
    .where(
      and(eq(staffUsers.brandId, me.brandId), eq(staffUsers.role, "hq_admin"), eq(staffUsers.isActive, true), ne(staffUsers.id, exceptId)),
    );
  return (row?.n ?? 0) > 0;
}

const targetId = dbId;

/** 每家门店启用中的员工账号数（开店清单用）。只给数字，不带任何账号信息；总部账号不挂门店，不算。 */
export async function countActiveStaffByBranch(): Promise<Map<number, number>> {
  const rows = await db
    .select({ branchId: staffUsers.branchId, n: count() })
    .from(staffUsers)
    .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.isActive, true), isNotNull(staffUsers.branchId)))
    .groupBy(staffUsers.branchId);
  return new Map(rows.map((r) => [r.branchId!, r.n]));
}

// ---------- 列表 ----------

/** 操作者能看到的账号：总部管理员看全部（可按门店筛），分店经理只看本店，分店员工看不到任何账号。 */
export async function listStaff(actor: { id: number }, opts: { branchId?: number } = {}): Promise<StaffAccount[]> {
  const [me] = await db
    .select({ id: staffUsers.id, role: staffUsers.role, branchId: staffUsers.branchId, brandId: staffUsers.brandId })
    .from(staffUsers)
    .where(activeActor(actor.id));
  if (!me || me.role === "branch_staff") return [];

  const branchId = me.role === "branch_manager" ? me.branchId : (opts.branchId ?? null);
  if (me.role === "branch_manager" && opts.branchId !== undefined && opts.branchId !== me.branchId) return [];

  const [rows, branches] = await Promise.all([
    db
      .select({
        id: staffUsers.id,
        email: staffUsers.email,
        name: staffUsers.name,
        role: staffUsers.role,
        branchId: staffUsers.branchId,
        locale: staffUsers.locale,
        isActive: staffUsers.isActive,
        lastLoginAt: staffUsers.lastLoginAt,
      })
      .from(staffUsers)
      .where(and(eq(staffUsers.brandId, me.brandId), branchId === null ? undefined : eq(staffUsers.branchId, branchId)))
      .orderBy(asc(staffUsers.id)),
    listBranches({ includeInactive: true }),
  ]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const rank = (r: StaffRole) => STAFF_ROLES.length - STAFF_ROLES.indexOf(r); // 总部管理员 → 经理 → 员工
  return rows
    .map((r) => ({ ...r, branchName: r.branchId === null ? null : (branchName.get(r.branchId) ?? null), isSelf: r.id === me.id, canManage: canManageStaff(me, r) }))
    .sort((a, b) => rank(b.role) - rank(a.role) || (a.branchId ?? 0) - (b.branchId ?? 0) || a.name.localeCompare(b.name));
}

// ---------- 新建 ----------

export async function createStaffAccount(actor: { id: number }, input: unknown): Promise<StaffAdminResult | { ok: true; id: number }> {
  const parsed = createStaffSchema.safeParse(input);
  if (!parsed.success) return fail("invalid");
  const data = parsed.data;
  const passwordHash = await hashPassword(data.password); // 慢，放在锁外面
  const fields = { email: data.email, name: data.name, role: data.role, branchId: data.branchId, locale: data.locale };

  return inAdminTx(actor.id, async (tx, me) => {
    if (!canManageStaff(me, data)) return fail("forbidden");
    if (data.branchId !== null && !(await getBranch(data.branchId, tx))) return fail("branch_not_found");
    const [row] = await tx
      .insert(staffUsers)
      .values({ ...fields, passwordHash, brandId: me.brandId })
      .onConflictDoNothing()
      .returning({ id: staffUsers.id });
    return row ? { ok: true as const, id: row.id } : fail("email_taken");
  });
}

// ---------- 修改资料 / 角色 / 门店 ----------

export const updateStaffSchema = z
  .object({
    name: textInput().trim().min(1).max(100),
    role: z.enum(STAFF_ROLES),
    branchId: dbId.nullable().default(null),
    locale: z.enum(routing.locales),
    /** 打开编辑面板时看到的值。带了就只在账号还是这样时才保存（登录时间不算）。 */
    opened: z.object({ name: textInput(), role: z.enum(STAFF_ROLES), branchId: dbId.nullable(), locale: textInput() }).optional(),
  })
  .refine((s) => (s.role === "hq_admin") === (s.branchId === null), { path: ["branchId"] });

export async function updateStaffAccount(actor: { id: number }, id: number, input: unknown): Promise<StaffAdminResult> {
  const parsedId = targetId.safeParse(id);
  const parsed = updateStaffSchema.safeParse(input);
  if (!parsedId.success || !parsed.success) return fail("invalid");
  const next = parsed.data;

  return inAdminTx(actor.id, async (tx, me) => {
    const target = await loadTarget(tx, me, parsedId.data);
    if (!target) return fail("not_found");
    // 改前、改后都得在操作者的管辖内：分店经理不能把员工升成经理，也不能把员工转到别的门店。
    if (!canManageStaff(me, target) || !canManageStaff(me, next)) return fail("forbidden");
    if (target.id === me.id && (next.role !== target.role || next.branchId !== target.branchId)) return fail("self");
    if (next.branchId !== null && next.branchId !== target.branchId && !(await getBranch(next.branchId, tx))) return fail("branch_not_found");
    if (target.role === "hq_admin" && target.isActive && next.role !== "hq_admin" && !(await hasOtherActiveAdmin(tx, me, target.id))) {
      return fail("last_admin");
    }
    const { opened } = next;
    const unchanged =
      opened &&
      and(
        eq(staffUsers.name, opened.name),
        eq(staffUsers.role, opened.role),
        opened.branchId === null ? isNull(staffUsers.branchId) : eq(staffUsers.branchId, opened.branchId),
        eq(staffUsers.locale, opened.locale),
      );
    const [saved] = await tx
      .update(staffUsers)
      .set({ name: next.name, role: next.role, branchId: next.branchId, locale: next.locale })
      .where(and(eq(staffUsers.id, target.id), unchanged))
      .returning({ id: staffUsers.id });
    return saved ? { ok: true as const } : fail("changed");
  });
}

// ---------- 停用 / 启用 ----------

/** 停用会立刻删除该员工的所有登录会话；启用后需要重新登录。 */
export async function setStaffAccountActive(actor: { id: number }, id: number, isActive: boolean): Promise<StaffAdminResult> {
  const parsedId = targetId.safeParse(id);
  if (!parsedId.success || typeof isActive !== "boolean") return fail("invalid");

  return inAdminTx(actor.id, async (tx, me) => {
    const target = await loadTarget(tx, me, parsedId.data);
    if (!target) return fail("not_found");
    if (!canManageStaff(me, target)) return fail("forbidden");
    if (!isActive) {
      if (target.id === me.id) return fail("self");
      if (target.role === "hq_admin" && target.isActive && !(await hasOtherActiveAdmin(tx, me, target.id))) return fail("last_admin");
    }
    await tx.update(staffUsers).set({ isActive }).where(eq(staffUsers.id, target.id));
    if (!isActive) await tx.delete(staffSessions).where(eq(staffSessions.staffId, target.id));
    return { ok: true as const };
  });
}

// ---------- 重置密码 ----------

const newPassword = z.string().min(10).max(128);

/** 管理员直接输入新密码（不发邮件，也看不到旧密码）；该员工所有登录会话立刻失效，要用新密码重新登录。 */
export async function resetStaffPassword(actor: { id: number }, id: number, password: string): Promise<StaffAdminResult> {
  const parsedId = targetId.safeParse(id);
  const parsed = newPassword.safeParse(password);
  if (!parsedId.success || !parsed.success) return fail("invalid");
  const passwordHash = await hashPassword(parsed.data);

  return inAdminTx(actor.id, async (tx, me) => {
    const target = await loadTarget(tx, me, parsedId.data);
    if (!target) return fail("not_found");
    if (!canManageStaff(me, target)) return fail("forbidden");
    await tx.update(staffUsers).set({ passwordHash }).where(eq(staffUsers.id, target.id));
    await tx.delete(staffSessions).where(eq(staffSessions.staffId, target.id));
    return { ok: true as const };
  });
}
