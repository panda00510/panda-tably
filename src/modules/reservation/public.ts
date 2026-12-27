import { and, eq } from "drizzle-orm";
import type { LocalizedText } from "@/i18n/localized-text";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { createRateLimiter } from "@/lib/rate-limit";
import { getBranch } from "@/modules/branches";
import { MAX_GUEST_CHANGES } from "./rules";
import type { ReservationStatus } from "./schema";
import { reservations } from "./schema";

/**
 * 预订的公开编号（D19）：数据库默认值生成的 24 位小写十六进制（约 90 位随机数，见 schema.ts），
 * 不含自增 id、门店、时间等任何信息，不可猜。确认页 /book/r/<code> 和以后 WhatsApp 里的链接用它。
 */
export const PUBLIC_CODE_PATTERN = /^[0-9a-f]{24}$/;
export const isPublicCode = (s: string): boolean => PUBLIC_CODE_PATTERN.test(s);

/** 确认页能看到的内容：只有食客自己填的（姓名、人数、备注）加时间、状态和门店信息。不含手机号、自增 id、桌号。 */
export type PublicReservation = {
  status: ReservationStatus;
  startAt: Date;
  endAt: Date;
  partySize: number;
  guestName: string;
  note: string | null;
  /** 还能自助改几次时间。 */
  changesLeft: number;
  /** 自助改过几次：日历文件的版本号。 */
  guestChanges: number;
  branch: { slug: string; name: LocalizedText; address: LocalizedText; phone: string | null; timeZone: string };
};

/** 按公开编号取预订；格式不对（不查库）、不存在都返回 null——对外没有区别。 */
export async function getReservationByPublicCode(code: string): Promise<PublicReservation | null> {
  if (!isPublicCode(code)) return null;
  const [row] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.publicCode, code)));
  if (!row) return null;
  const branch = await getBranch(row.branchId);
  if (!branch) return null;
  return {
    status: row.status,
    startAt: row.startAt,
    endAt: row.endAt,
    partySize: row.partySize,
    guestName: row.guestName,
    note: row.note,
    changesLeft: Math.max(0, MAX_GUEST_CHANGES - row.guestChanges),
    guestChanges: row.guestChanges,
    branch: { slug: branch.slug, name: branch.name, address: branch.address, phone: branch.phone, timeZone: branch.timezone },
  };
}

/** 这个幂等键在本店订出过的预订编号；订座页超时或刷新后靠它问「上一次到底订上没有」。 */
export async function findCodeByIdempotencyKey(branchId: number, key: string): Promise<string | null> {
  const [row] = await db
    .select({ code: reservations.publicCode })
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.branchId, branchId), eq(reservations.idempotencyKey, key)));
  return row?.code ?? null;
}

// 确认页的查询限流：每个 IP 每分钟 60 次（进程内存、尽力而为，同 lib/rate-limit.ts 的说明）。取不到 IP 就不限（别把所有人归到同一个键上）。
const lookupLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });
export const checkPublicLookup = (ip: string | undefined): { ok: boolean } => (ip ? lookupLimit(`lookup:${ip}`) : { ok: true });
