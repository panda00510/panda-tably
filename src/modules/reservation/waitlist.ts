// 现场候位（D33）。个人数据：手机号只在「等待中」保留，营业日过去后姓名和备注也清掉（purge）。
import { and, asc, eq, isNotNull, lt, ne, or } from "drizzle-orm";
import { z } from "zod";
import { textInput } from "@/lib/input";
import { ANONYMISED_NAME } from "@/lib/anonymised";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { listTables, lockTable, TableNotFoundError } from "@/modules/branch-tables";
import { getBranch, listBranches, type Branch } from "@/modules/branches";
import { getFloor, openTable, TableBookedError, TableInUseError } from "@/modules/qr-ordering";
import { currentBusinessDate } from "./business-day";
import { noteField, phoneField } from "./create";
import type { Tx } from "./phone-lock";
import { waitlistEntries } from "./schema";
import { getBookingRules } from "./service";
import { quoteWait, tableOutlook, type Waitlist, type WaitReason, type WaitTable } from "./waitlist-types";

const inBranch = (branchId: number) => and(eq(waitlistEntries.brandId, CURRENT_BRAND_ID), eq(waitlistEntries.branchId, branchId));

/** 行上还有个人信息要清（或还挂着「等待中」要结束）。purge 和 purgeWaitlists 挑门店共用。 */
const scrubbable = or(ne(waitlistEntries.name, ANONYMISED_NAME), isNotNull(waitlistEntries.phone), isNotNull(waitlistEntries.note));
const stillWaiting = eq(waitlistEntries.status, "waiting");

/**
 * 过去营业日的行：姓名、手机号、备注清掉，还挂着「等待中」的记为已离开。
 * 读候位名单时做一次，通知 worker 另外每小时对所有门店做一次（purgeWaitlists）。
 */
async function purge(branchId: number, today: string, now: Date) {
  const past = and(inBranch(branchId), lt(waitlistEntries.businessDate, today));
  await db.update(waitlistEntries).set({ status: "left", closedAt: now }).where(and(past, stillWaiting));
  await db.update(waitlistEntries).set({ name: ANONYMISED_NAME, phone: null, note: null }).where(and(past, scrubbable));
}

/** 通知 worker 定时调用：所有门店（含停用的）过了营业日的候位个人数据一起清掉，不靠有人打开页面。 */
export async function purgeWaitlists(now = new Date()) {
  // 只看可能有过期数据的门店。营业日最多比 UTC 日期超前一天（时区最多 +14），所以晚于今天（UTC）的行一定还没过期。
  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  const due = await db
    .selectDistinct({ id: waitlistEntries.branchId })
    .from(waitlistEntries)
    .where(and(eq(waitlistEntries.brandId, CURRENT_BRAND_ID), lt(waitlistEntries.businessDate, tomorrow), or(stillWaiting, scrubbable)));
  if (due.length === 0) return;
  const ids = new Set(due.map((d) => d.id));
  const failed: string[] = [];
  for (const branch of (await listBranches({ includeInactive: true })).filter((b) => ids.has(b.id))) {
    // 一家店出错（时区填坏了之类）不能让后面的店都留着个人数据。
    try {
      await purge(branch.id, await currentBusinessDate(branch, now), now);
    } catch (e) {
      failed.push(`${branch.slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failed.length) throw new Error(`${failed.length} 家门店清理失败（其余已清）：${failed.join("；")}`);
}

async function outlook(branch: Branch, now: Date): Promise<WaitTable[]> {
  const [floor, rules] = await Promise.all([getFloor(branch.id, now), getBookingRules(branch.id)]);
  return tableOutlook(floor, rules);
}

const rowsOn = (branchId: number, date: string) =>
  db
    .select()
    .from(waitlistEntries)
    .where(and(inBranch(branchId), eq(waitlistEntries.businessDate, date)))
    .orderBy(asc(waitlistEntries.createdAt), asc(waitlistEntries.id));

/** 本营业日的候位名单（等待中和已结束的都给，按登记先后）和每张桌的空闲情况。 */
export async function getWaitlist(branchId: number, now = new Date()): Promise<Waitlist> {
  const branch = await getBranch(branchId);
  if (!branch) return { entries: [], tables: [] };
  const today = await currentBusinessDate(branch, now);
  await purge(branchId, today, now);
  const [rows, tables, all] = await Promise.all([rowsOn(branchId, today), outlook(branch, now), listTables(branchId, { includeArchived: true })]);
  const code = new Map(all.map((t) => [t.id, t.code]));
  return {
    tables,
    entries: rows.map((r) => ({
      id: r.id,
      name: r.name,
      partySize: r.partySize,
      phone: r.phone,
      note: r.note,
      status: r.status,
      createdAt: r.createdAt.getTime(),
      closedAt: r.closedAt?.getTime() ?? null,
      quotedMinutes: r.quotedMinutes,
      tableCode: (r.tableId !== null && code.get(r.tableId)) || null,
    })),
  };
}

export const waitInput = z.object({
  name: textInput().trim().min(1).max(80),
  partySize: z.int().min(1).max(100),
  /** 选填；填了就必须是合法号码。 */
  phone: z
    .string()
    .trim()
    .max(40)
    .transform((s) => s || null)
    .pipe(phoneField.nullable()),
  note: noteField,
  key: z.string().regex(/^[A-Za-z0-9_.-]{8,100}$/),
});

/** 登记一组。同一个 key 重复提交只登记一次。估时在服务端按当下桌态算，存下来当作「当时告诉客人的时间」。 */
export async function addToWaitlist(branchId: number, rawInput: unknown, opts: { now?: Date } = {}): Promise<{ ok: boolean }> {
  const input = waitInput.parse(rawInput);
  const now = opts.now ?? new Date();
  const branch = await getBranch(branchId);
  if (!branch?.isActive) return { ok: false };
  const date = await currentBusinessDate(branch, now);
  const [rows, tables] = await Promise.all([rowsOn(branchId, date), outlook(branch, now)]);
  const queue = rows.filter((r) => r.status === "waiting").map((r) => ({ partySize: r.partySize, createdAt: r.createdAt.getTime() }));
  const quote = quoteWait(input.partySize, queue, tables);
  await db
    .insert(waitlistEntries)
    .values({
      brandId: CURRENT_BRAND_ID,
      branchId,
      businessDate: date,
      name: input.name,
      partySize: input.partySize,
      phone: input.phone,
      note: input.note,
      quotedMinutes: quote.kind === "minutes" ? quote.minutes : null,
      clientKey: input.key,
      createdAt: now,
    })
    .onConflictDoNothing({ target: [waitlistEntries.brandId, waitlistEntries.clientKey] });
  return { ok: true };
}

type Outcome = { ok: true } | { ok: false; reason: WaitReason };
const no = (reason: WaitReason): Outcome => ({ ok: false, reason });

/** 开台后在锁下发现桌子刚被改小：抛它让事务回滚。 */
class TableShrunk extends Error {}

async function lockEntry(tx: Tx, branchId: number, id: number) {
  const [row] = await tx
    .select()
    .from(waitlistEntries)
    .where(and(inBranch(branchId), eq(waitlistEntries.id, id)))
    .for("update");
  return row ?? null;
}

/**
 * 安排入座：走和散客开台同一个 openTable（排他约束 + 每桌一个活会话），和改候位状态在同一个事务里。
 * 两个人同时安排同一组：行锁排队，后到的 bad_state；两组抢同一张桌：后到的开台失败，整个回滚，仍在候位。
 * until = 员工看到的「最晚坐到」时间（后面有订座）；null 按默认用餐时长——期间如果新订座占了这张桌，开台会被拒，不会悄悄缩短。
 */
export async function seatFromWaitlist(
  branchId: number,
  entryId: number,
  tableId: number,
  opts: { until?: number | null; openedBy?: number | null; now?: Date } = {},
): Promise<Outcome> {
  const now = opts.now ?? new Date();
  const [tables, rules] = await Promise.all([listTables(branchId), getBookingRules(branchId)]);
  const table = tables.find((t) => t.id === tableId);
  const minutes = opts.until == null ? rules.durationMinutes : Math.min(rules.durationMinutes, Math.floor((opts.until - now.getTime()) / 60_000));
  try {
    return await db.transaction(async (tx) => {
      const entry = await lockEntry(tx, branchId, entryId);
      if (!entry) return no("not_found");
      if (entry.status !== "waiting") return no("bad_state");
      if (!table) return no("not_found");
      if (table.capacityMax < entry.partySize) return no("table_too_small");
      if (minutes < 15) return no("table_booked");
      const session = await openTable(branchId, { tableId, partySize: entry.partySize, durationMinutes: minutes, openedBy: opts.openedBy ?? null }, now, tx);
      // 上面看到的容量是锁外读的，可能正被改小。openTable 占桌时已锁住桌台行，这里在锁下再核一次。
      // 不能提前锁：散客开台是先写会话再锁桌，反过来会死锁。
      if (!(await lockTable(tx, tableId, entry.partySize))) throw new TableShrunk();
      await tx
        .update(waitlistEntries)
        .set({ status: "seated", phone: null, tableId, sessionId: session.id, closedAt: now })
        .where(eq(waitlistEntries.id, entryId));
      return { ok: true };
    });
  } catch (e) {
    if (e instanceof TableShrunk) return no("table_too_small");
    if (e instanceof TableInUseError) return no("table_in_use");
    if (e instanceof TableBookedError) return no("table_booked");
    if (e instanceof TableNotFoundError) return no("not_found");
    throw e;
  }
}

/** 客人走了 / 不等了。重复点是空操作。 */
export async function leaveWaitlist(branchId: number, entryId: number, opts: { now?: Date } = {}): Promise<Outcome> {
  return db.transaction(async (tx) => {
    const entry = await lockEntry(tx, branchId, entryId);
    if (!entry) return no("not_found");
    if (entry.status === "left") return { ok: true };
    if (entry.status !== "waiting") return no("bad_state");
    await tx.update(waitlistEntries).set({ status: "left", phone: null, closedAt: opts.now ?? new Date() }).where(eq(waitlistEntries.id, entryId));
    return { ok: true };
  });
}

/** 会员匿名化（PDPA）：这个号码还在候位的行（只有它们还留着手机号）姓名、手机号、备注一起清掉。 */
export async function anonymiseWaitlistByPhone(tx: Tx, phone: string): Promise<number> {
  const rows = await tx
    .update(waitlistEntries)
    .set({ name: ANONYMISED_NAME, phone: null, note: null })
    .where(and(eq(waitlistEntries.brandId, CURRENT_BRAND_ID), eq(waitlistEntries.phone, phone)))
    .returning({ id: waitlistEntries.id });
  return rows.length;
}
