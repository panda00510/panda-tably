import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import { dbId, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getBranch } from "@/modules/branches";
import { burnPasswordCheck, hashPassword, verifyPassword } from "./password";
import type { Actor } from "./policy";
import { loginFailures, STAFF_ROLES, staffSessions, staffUsers } from "./schema";

export const SESSION_COOKIE = "pt_session";

/** 会话 cookie 的属性：JS 读不到（httpOnly），生产环境只走 HTTPS，跨站请求不带（防 CSRF）。 */
export const sessionCookieOptions = (expires: Date) =>
  ({ httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires }) as const;

const SESSION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// 防暴力破解：15 分钟内同一邮箱失败 5 次、或同一 IP 失败 20 次，暂停登录。
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 20;

export type Staff = Actor & { name: string; email: string; locale: string };

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// ---------- 员工账号 ----------

export const createStaffSchema = z
  .object({
    email: z.string().trim().pipe(z.email()).transform(normalizeEmail), // 登录时也会去空格，所以建号时同样容忍首尾空格
    name: textInput().trim().min(1).max(100),
    // 只限长度，不强制「大小写+数字+符号」（NIST 800-63B）。上限防止超长输入拖慢哈希。
    password: z.string().min(10).max(128),
    role: z.enum(STAFF_ROLES),
    branchId: dbId.nullable().default(null),
    locale: z.enum(routing.locales).default(routing.defaultLocale),
  })
  .refine((s) => (s.role === "hq_admin") === (s.branchId === null), {
    message: "HQ admins have no branch; branch roles must have one",
    path: ["branchId"],
  });

export async function createStaff(input: z.input<typeof createStaffSchema>): Promise<Staff> {
  const data = createStaffSchema.parse(input);
  if (data.branchId !== null && !(await getBranch(data.branchId))) throw new Error(`Branch ${data.branchId} not found`);

  const [row] = await db
    .insert(staffUsers)
    .values({ ...data, passwordHash: await hashPassword(data.password), brandId: CURRENT_BRAND_ID })
    .returning();
  return toStaff(row!);
}

/** 停用账号会立刻踢掉该员工所有登录会话；重新启用需要重新登录。 */
export async function setStaffActive(staffId: number, isActive: boolean) {
  await db.transaction(async (tx) => {
    await tx
      .update(staffUsers)
      .set({ isActive })
      .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.id, staffId)));
    if (!isActive) await tx.delete(staffSessions).where(eq(staffSessions.staffId, staffId));
  });
}

/** 员工自己的界面语种偏好；下次登录时据此设置语种 cookie。 */
export async function setStaffLocale(staffId: number, locale: string) {
  const parsed = z.enum(routing.locales).parse(locale);
  await db
    .update(staffUsers)
    .set({ locale: parsed })
    .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.id, staffId)));
}

/**
 * 按 id 从数据库重读一个**启用中**的员工的权限信息（找不到或已停用返回 null）。
 * 给「敏感操作」的 service 做第二道检查用：不信调用方手里可能已过期的角色（比如刚被降级 / 停用的人）。
 */
export async function getActiveStaffActor(staffId: number): Promise<Actor | null> {
  const [row] = await db
    .select({ id: staffUsers.id, role: staffUsers.role, branchId: staffUsers.branchId })
    .from(staffUsers)
    .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)));
  return row ?? null;
}

/** 一批员工的名字（含已停用的）：历史记录里「谁做的」。删掉的员工不在结果里。 */
export async function getStaffNames(ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: staffUsers.id, name: staffUsers.name })
    .from(staffUsers)
    .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), inArray(staffUsers.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

function toStaff(row: typeof staffUsers.$inferSelect): Staff {
  return { id: row.id, role: row.role, branchId: row.branchId, name: row.name, email: row.email, locale: row.locale };
}

// ---------- 登录 / 会话 ----------

export type LoginResult =
  | { ok: true; staff: Staff; token: string; expiresAt: Date }
  | { ok: false; reason: "invalid_credentials" | "rate_limited" };

/**
 * 邮箱 + 密码登录。失败时不区分「没这个邮箱」和「密码错」，也不区分「账号已停用」，统一 invalid_credentials。
 * ip 来自请求头，仅用于限流。
 */
export async function login(emailInput: string, password: string, ip: string): Promise<LoginResult> {
  const email = normalizeEmail(emailInput);
  const since = new Date(Date.now() - FAILURE_WINDOW_MS);

  // 先记一条再数（数到的包含自己）：「先数后记」时，同时发出的一批请求读到的都是旧值，会一起通过。密码对了再删掉。
  const [attempt] = await db.insert(loginFailures).values({ email, ip }).returning({ id: loginFailures.id });
  const [[byEmail], [byIp]] = await Promise.all([
    db.select({ n: count() }).from(loginFailures).where(and(eq(loginFailures.email, email), gt(loginFailures.at, since))),
    db.select({ n: count() }).from(loginFailures).where(and(eq(loginFailures.ip, ip), gt(loginFailures.at, since))),
  ]);
  if ((byEmail?.n ?? 0) > MAX_FAILURES_PER_EMAIL || (byIp?.n ?? 0) > MAX_FAILURES_PER_IP) {
    await db.delete(loginFailures).where(eq(loginFailures.id, attempt!.id)); // 被挡下的不累计，否则锁定会一直续下去
    return { ok: false, reason: "rate_limited" };
  }

  const [row] = await db
    .select()
    .from(staffUsers)
    .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.email, email)));

  const valid = row ? await verifyPassword(password, row.passwordHash) : (await burnPasswordCheck(password), false);
  if (!row || !valid || !row.isActive) {
    // ponytail: 顺手清理一天前的失败记录，量大时改成定时任务。
    await db.delete(loginFailures).where(lt(loginFailures.at, new Date(Date.now() - DAY_MS)));
    return { ok: false, reason: "invalid_credentials" };
  }

  await db.delete(loginFailures).where(eq(loginFailures.email, email));
  await db.update(staffUsers).set({ lastLoginAt: new Date() }).where(eq(staffUsers.id, row.id));
  const { token, expiresAt } = await createSession(row.id);
  return { ok: true, staff: toStaff(row), token, expiresAt };
}

async function createSession(staffId: number) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY_MS);
  await db.insert(staffSessions).values({ tokenHash: hashToken(token), staffId, expiresAt });
  return { token, expiresAt };
}

/**
 * 校验 cookie 里的会话 token。无效、过期、账号停用都返回 null。
 * 滑动续期：剩余不足一半有效期时延长到 7 天，并返回新的到期时间，调用方据此刷新 cookie。
 */
export async function validateSession(token: string): Promise<{ staff: Staff; renewedUntil: Date | null } | null> {
  const tokenHash = hashToken(token);
  const [row] = await db
    .select({ session: staffSessions, staff: staffUsers })
    .from(staffSessions)
    .innerJoin(staffUsers, eq(staffSessions.staffId, staffUsers.id))
    .where(and(eq(staffSessions.tokenHash, tokenHash), eq(staffUsers.brandId, CURRENT_BRAND_ID)));
  if (!row || !row.staff.isActive) return null;

  const now = Date.now();
  if (row.session.expiresAt.getTime() <= now) {
    await db.delete(staffSessions).where(eq(staffSessions.tokenHash, tokenHash));
    return null;
  }

  let renewedUntil: Date | null = null;
  if (row.session.expiresAt.getTime() - now < (SESSION_DAYS * DAY_MS) / 2) {
    renewedUntil = new Date(now + SESSION_DAYS * DAY_MS);
    await db.update(staffSessions).set({ expiresAt: renewedUntil }).where(eq(staffSessions.tokenHash, tokenHash));
  }
  return { staff: toStaff(row.staff), renewedUntil };
}

export async function logout(token: string) {
  await db.delete(staffSessions).where(eq(staffSessions.tokenHash, hashToken(token)));
}

/** 清理过期会话（可由定时任务调用）。 */
export async function purgeExpiredSessions() {
  await db.delete(staffSessions).where(lt(staffSessions.expiresAt, new Date()));
}
