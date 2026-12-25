import { zonedParts } from "@/lib/time";

/** 订座规则（对应 reservation_rules 表，由 getBookingRules 读出）。时间单位都是分钟。 */
export type BookingRules = {
  /** 时段步长，例如 30：每个营业区间从开门那刻起，每 30 分钟一个可订起点。 */
  slotMinutes: number;
  /** 默认用餐时长，也是一张桌被占用的长度。 */
  durationMinutes: number;
  /** 最短提前量：开始时间必须 ≥ now + 该值。 */
  minLeadMinutes: number;
  /** 最多可提前几天订（0 = 只能订今天，按门店本地日期算）。 */
  maxDaysAhead: number;
  minParty: number;
  maxParty: number;
  /** 翻台清理缓冲，计入占桌长度，不计入「必须在打烊前吃完」的判断。默认 0。 */
  turnoverMinutes?: number;
};

/** 可订桌台。capacity 取桌台最大座位数。 */
export type BookableTable = { id: number; capacity: number };

/** 某张桌的占用时间 [start, end)，预订、walk-in、手动封桌都是它。 */
export type TableBlock = { tableId: number; start: Date; end: Date };

export type AvailabilityInput = {
  /** 门店本地日期 "YYYY-MM-DD"。 */
  date: string;
  partySize: number;
  /** 门店时区，用来判断「今天」是哪天（max-days-ahead）。 */
  timeZone: string;
  now: Date;
  rules: BookingRules;
  /** 这个营业日的营业区间（branches 的 getOpenIntervals 输出，已含特殊日期）。 */
  intervals: readonly { start: Date; end: Date }[];
  tables: readonly BookableTable[];
  blocks: readonly TableBlock[];
};

const MINUTE = 60_000;
const DAY = 86_400_000;

/** date 比门店本地「今天」晚几天；日期格式不对得到 NaN。 */
function daysAhead(date: string, now: Date, timeZone: string): number {
  const parse = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN);
  return (parse(date) - parse(zonedParts(now, timeZone).date)) / DAY;
}

/**
 * 某天某人数的可订起始时间，升序、去重。
 * 一个起点可订，当且仅当：满足提前量；整段用餐在同一个营业区间内结束（不能超过打烊）；
 * 至少有一张够坐的桌，在 [起点, 起点+用餐时长+缓冲) 内没有任何 block。
 * 规则或人数不合法一律返回空数组，不抛错（输入校验在 service 层的 zod）。
 */
export function getAvailableSlots(input: AvailabilityInput): Date[] {
  const { date, partySize, timeZone, now, rules, intervals, tables, blocks } = input;
  if (rules.slotMinutes <= 0 || rules.durationMinutes <= 0) {
    throw new RangeError("slotMinutes and durationMinutes must be positive");
  }
  if (!Number.isInteger(partySize) || partySize < rules.minParty || partySize > rules.maxParty) return [];

  const ahead = daysAhead(date, now, timeZone);
  // 昨天这个营业日也要算：跨午夜的区间过了 0 点还没打烊，已经过去的起点由下面的提前量过滤掉。
  if (!(ahead >= -1 && ahead <= rules.maxDaysAhead)) return []; // 含 NaN

  const earliest = now.getTime() + rules.minLeadMinutes * MINUTE;
  const dining = rules.durationMinutes * MINUTE;
  const hold = dining + (rules.turnoverMinutes ?? 0) * MINUTE;
  const step = rules.slotMinutes * MINUTE;

  const fitting = tables.filter((t) => t.capacity >= partySize);
  if (fitting.length === 0) return [];
  const blocksByTable = new Map<number, TableBlock[]>();
  for (const b of blocks) blocksByTable.set(b.tableId, [...(blocksByTable.get(b.tableId) ?? []), b]);

  const starts = new Set<number>();
  for (const { start, end } of intervals) {
    for (let t = start.getTime(); t + dining <= end.getTime(); t += step) {
      if (t < earliest) continue;
      const free = fitting.some((table) =>
        (blocksByTable.get(table.id) ?? []).every((b) => b.end.getTime() <= t || b.start.getTime() >= t + hold),
      );
      if (free) starts.add(t);
    }
  }
  return [...starts].sort((a, b) => a - b).map((t) => new Date(t));
}

/** 时间被占了时给出的备选：离想要的时间最近的几个起点（不含它本身），按时间升序。 */
export function nearestSlots(slots: readonly Date[], around: Date, count = 3): Date[] {
  const gap = (s: Date) => Math.abs(s.getTime() - around.getTime());
  return slots
    .filter((s) => gap(s) > 0)
    .sort((a, b) => gap(a) - gap(b))
    .slice(0, count)
    .sort((a, b) => a.getTime() - b.getTime());
}
