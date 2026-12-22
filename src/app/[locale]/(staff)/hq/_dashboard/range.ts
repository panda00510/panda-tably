import { z } from "zod";
import { addDays, isoWeekdayOf, zonedParts } from "@/lib/time";

/** 看板的日期范围：门店本地日历日 [from, to]（含两端）。口径见 ARCHITECTURE 第 30 节。 */
export const PRESETS = ["today", "7d", "30d", "custom"] as const;
export type Preset = (typeof PRESETS)[number];
export const DEFAULT_PRESET: Preset = "7d";
/** 自定义范围最长天数：每天一根柱子，再长图就挤了；更长的复盘请分段看。 */
export const MAX_RANGE_DAYS = 92;

export type RangeProblem = "invalid" | "tooLong";
export type DateRange = {
  preset: Preset;
  from: string;
  to: string;
  /** 范围内每一天（含两端），升序。 */
  days: string[];
  /** 自定义范围没通过校验时的原因；这时 from / to 已经回落到默认范围。 */
  problem: RangeProblem | null;
};

/** 只认本世纪里真实存在的日历日："2026-02-30"、"2026-13-01"、"0000-01-01" 都不算。 */
const isRealDate = (s: string) => s.startsWith("20") && z.iso.date().safeParse(s).success;

const lastDays = (today: string, n: number) => ({ from: addDays(today, 1 - n), to: today });

const listDays = (from: string, to: string) => {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
};

/**
 * 地址栏参数 → 范围。`today` 是品牌基准时区下的今天（"YYYY-MM-DD"）：
 * 「今天 / 近 7 天 / 近 30 天」都从它往回数日历日（近 7 天 = 今天和前 6 天）。
 * 乱写、颠倒、不存在的日期、超长的范围都不抛错：回落到默认的近 7 天，并带回 problem 让界面提示。
 */
export function resolveRange(params: { range?: unknown; from?: unknown; to?: unknown }, today: string): DateRange {
  const preset = PRESETS.find((p) => p === params.range) ?? DEFAULT_PRESET;
  const make = (p: Preset, from: string, to: string, problem: RangeProblem | null = null): DateRange => ({ preset: p, from, to, days: listDays(from, to), problem });

  if (preset === "today") return make("today", today, today);
  if (preset === "7d" || preset === "30d") {
    const r = lastDays(today, preset === "7d" ? 7 : 30);
    return make(preset, r.from, r.to);
  }

  const { from, to } = params;
  const fallback = (problem: RangeProblem) => make(DEFAULT_PRESET, lastDays(today, 7).from, today, problem);
  if (typeof from !== "string" || typeof to !== "string" || !isRealDate(from) || !isRealDate(to) || from > to) return fallback("invalid");
  // 先算天数再展开：直接展开一个跨几千年的范围会把进程内存撑爆。
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) return fallback("tooLong");
  return make("custom", from, to);
}

/** 品牌基准时区下的今天。 */
export const todayIn = (timeZone: string, now: Date) => zonedParts(now, timeZone).date;

/** 周一 / 周日用来在趋势图上标周分隔（周一起算）。 */
export const isMonday = (day: string) => isoWeekdayOf(day) === 1;
