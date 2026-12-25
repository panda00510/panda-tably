import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt, inArray, lt, type SQL } from "drizzle-orm";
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
// 防暴力破解，达到任一上限就暂停登录，窗口 15 分钟。
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
// 主限制按「邮箱 + 来源 IP」：知道经理邮箱的人在别处试错，锁不住经理本人。
const MAX_FAILURES_PER_EMAIL_AND_IP = 5;
// 挡一个来源换着邮箱试；取不到 IP 时不算这条，否则所有没有 IP 的人共用一份额度。
const MAX_FAILURES_PER_IP = 20;
// 兜底：挡换着 IP 试同一个账号。这一条能把账号整个锁住，所以放得宽。
const MAX_FAILURES_PER_EMAIL = 30;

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
 * ip 来自请求头（可能取不到），仅用于限流。
 */
export async function login(emailInput: string, password: string, ip: string | undefined): Promise<LoginResult> {
  const email = normalizeEmail(emailInput);
  const since = new Date(Date.now() - FAILURE_WINDOW_MS);

  const source = ip ?? "unknown"; // ip 列不可空
  const sameEmail = eq(loginFailures.email, email);
  const samePair = and(sameEmail, eq(loginFailures.ip, source));
  const recent = async (where: SQL | undefined) =>
    (await db.select({ n: count() }).from(loginFailures).where(and(where, gt(loginFailures.at, since))))[0]!.n;

  // 先记一条再数（数到的包含自己）：「先数后记」时，同时发出的一批请求读到的都是旧值，会一起通过。密码对了再删掉。
  const [attempt] = await db.insert(loginFailures).values({ email, ip: source }).returning({ id: loginFailures.id });
  const [byPair, byIp, byEmail] = await Promise.all([
    recent(samePair),
    ip ? recent(eq(loginFailures.ip, ip)) : 0,
    recent(sameEmail),
  ]);
  if (byPair > MAX_FAILURES_PER_EMAIL_AND_IP || byIp > MAX_FAILURES_PER_IP || byEmail > MAX_FAILURES_PER_EMAIL) {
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

  // 算哈希要几百毫秒，这期间密码可能被重置、账号可能被停用（两者都会删掉已有会话）。
  // 锁住员工行再复核一遍：改动要么排在前面（这里读到新值，拒绝），要么排在后面（连这条会话一起删）。
  const session = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ passwordHash: staffUsers.passwordHash, isActive: staffUsers.isActive })
      .from(staffUsers)
      .where(eq(staffUsers.id, row.id))
      .for("update");
    if (!current?.isActive || current.passwordHash !== row.passwordHash) return null;
    await tx.update(staffUsers).set({ lastLoginAt: new Date() }).where(eq(staffUsers.id, row.id));
    return createSession(tx, row.id);
  });
  if (!session) return { ok: false, reason: "invalid_credentials" };

  // 只清本来源的：全清的话，本人每登录一次，别处攻击者的计数就归零。
  await db.delete(loginFailures).where(samePair);
  return { ok: true, staff: toStaff(row), ...session };
}

async function createSession(exec: Pick<typeof db, "insert">, staffId: number) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY_MS);
  await exec.insert(staffSessions).values({ tokenHash: hashToken(token), staffId, expiresAt });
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

/** 清理过期会话。worker 每小时调一次（没人再用的会话，校验时碰不到，只能靠它删）。 */
export async function purgeExpiredSessions() {
  await db.delete(staffSessions).where(lt(staffSessions.expiresAt, new Date()));
}
