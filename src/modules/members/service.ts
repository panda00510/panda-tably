import { and, count, desc, eq, ilike, isNull, like, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { anonymisedPhone, ANONYMISED_NAME, isAnonymisedPhone } from "@/lib/anonymised";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { members } from "./schema";

export type Member = typeof members.$inferSelect;
/** 事务或连接池：和别的模块的 Executor 同形状，调用方（reservation）传自己的 tx。 */
export type Executor = Pick<typeof db, "insert" | "select" | "update">;

export type UpsertMemberInput = {
  phone: string;
  name: string;
  locale: string;
  /** 已有会员要不要改成这个姓名。只有员工的订座和改动给 true：线上订座只凭一个手机号，填别人的号码不能改掉别人的名字。 */
  overwriteName: boolean;
};

/**
 * 按手机号 upsert 会员。一条 INSERT … ON CONFLICT：并发的两个订座同一个号，只会有一行会员（唯一索引裁决，不靠先查后写）。
 * 语种取最近一次订座填的，姓名只在 overwriteName 时覆盖（新会员总是用填的姓名）；last_seen_at 只增不减。传 tx 就和调用方的预订同生共死（预订回滚，会员也不会留下）。
 * 调用方负责传 E.164 手机号（数据库有 check 兜底）。
 */
export async function upsertMember(input: UpsertMemberInput, exec: Executor = db): Promise<Member> {
  const [row] = await exec
    .insert(members)
    .values({ brandId: CURRENT_BRAND_ID, phone: input.phone, name: input.name, locale: input.locale })
    .onConflictDoUpdate({
      target: [members.brandId, members.phone],
      set: { name: input.overwriteName ? input.name : undefined, locale: input.locale, lastSeenAt: sql`GREATEST(${members.lastSeenAt}, now())`, updatedAt: sql`now()` },
    })
    .returning();
  return row!;
}

export async function getMember(id: number, exec: Executor = db): Promise<Member | null> {
  const [row] = await exec
    .select()
    .from(members)
    .where(and(eq(members.brandId, CURRENT_BRAND_ID), eq(members.id, id)));
  return row ?? null;
}

export async function getMemberByPhone(phone: string): Promise<Member | null> {
  const [row] = await db
    .select()
    .from(members)
    .where(and(eq(members.brandId, CURRENT_BRAND_ID), eq(members.phone, phone)));
  return row ?? null;
}

export const PAGE_SIZE = 20;
const MAX_QUERY = 60;

/** LIKE 里的 \ % _ 当字面字符处理，别让搜索框里的 % 变成通配。 */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * 搜索条件：姓名模糊匹配；如果输入看起来像手机号（只含数字、+、空格、连字符、括号，且至少 3 位数字），再按手机号数字片段匹配。
 * 手机号片段是「包含」匹配（输入尾号 4567 就能找到 +6591234567）。空白输入当作没有搜索。
 */
function searchFilter(query: string | undefined) {
  const q = (query ?? "").trim().slice(0, MAX_QUERY);
  if (!q) return undefined;
  const byName = ilike(members.name, `%${escapeLike(q)}%`);
  const digits = q.replace(/\D/g, "");
  const phoneLike = /^[+\d\s\-().]+$/.test(q) && digits.length >= 3;
  // 匿名化会员的墓碑号（anon:<id>）里也有数字，不能被手机号搜索命中；它们只能按姓名（占位）找到。
  return phoneLike ? or(byName, and(like(members.phone, `%${digits}%`), isNull(members.anonymisedAt))) : byName;
}

export type MemberPage = { rows: Member[]; total: number; page: number; pageCount: number; pageSize: number };

/**
 * 会员列表，最近订座的在前（同一时刻按 id 倒序，保证翻页稳定）。page 从 1 开始；超出范围就落在最后一页。
 * 到店 / no-show 等统计不在这里：由页面拿这一页的手机号去问 reservation 模块。
 */
export async function listMembers(opts: { query?: string; page?: number } = {}): Promise<MemberPage> {
  const where = and(eq(members.brandId, CURRENT_BRAND_ID), searchFilter(opts.query));
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(members).where(where);
  const pageCount = Math.max(1, Math.ceil(n / PAGE_SIZE));
  const requested = Number.isFinite(opts.page) ? Math.trunc(opts.page!) : 1;
  const page = Math.min(Math.max(1, requested), pageCount);
  const rows = await db
    .select()
    .from(members)
    .where(where)
    .orderBy(desc(members.lastSeenAt), desc(members.id))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows, total: n, page, pageCount, pageSize: PAGE_SIZE };
}

/**
 * 列表里的手机号只露开头 3 位和末 4 位：+6591234567 → +65 •••• 4567。
 * 完整号码只在会员详情页（总部管理员）出现，也不写日志。
 */
export const maskPhone = (phone: string) => (isAnonymisedPhone(phone) ? "—" : `${phone.slice(0, 3)} •••• ${phone.slice(-4)}`);

/**
 * 匿名化一个会员（M6.3，PDPA）：姓名 → 固定占位、手机号 → 墓碑号 anon:<id>、写下 anonymised_at。语种、首次 / 最近出现时间保留（不识别个人）。
 * 带 `anonymised_at IS NULL` 条件：重复调用什么也不改，返回 false（调用方据此判断「已经匿名化过」）。
 * 墓碑号让 (品牌, 手机号) 唯一索引腾出原来的真实号码：之后同一个号码再订座，upsert 会插入一个全新的会员，不会碰这一行。
 * 预订和通知上的个人信息由各自的模块清理（reservation / notifications），这里只管会员表；调用方在同一个事务里把三者串起来（privacy 模块）。
 */
export async function anonymiseMember(id: number, exec: Executor = db): Promise<boolean> {
  const rows = await exec
    .update(members)
    .set({ name: ANONYMISED_NAME, phone: anonymisedPhone(id), anonymisedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(members.brandId, CURRENT_BRAND_ID), eq(members.id, id), isNull(members.anonymisedAt)))
    .returning({ id: members.id });
  return rows.length > 0;
}
