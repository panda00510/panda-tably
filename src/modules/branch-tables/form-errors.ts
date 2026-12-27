import { z } from "zod";
import { isForeignKeyViolation } from "@/lib/db/errors";
import {
  AreaNotEmptyError,
  AreaNotFoundError,
  LayoutFullError,
  TableCodeTakenError,
  TableArchivedError, TableHasLiveSessionError,
  TableHasUpcomingBlocksError,
  TableNotFoundError,
  TableSpotInvalidError,
  TableTooSmallError,
} from "./service";

// 桌台设置页的操作结果，在 server action 和界面之间传递（只含可序列化的数据）。

export type TablesActionError = "invalid" | "codeTaken" | "notFound" | "notEmpty" | "spotTaken" | "layoutFull" | "hasUpcoming" | "hasLiveSession" | "tooSmall" | "archived";

/** id：新建成功时给出新记录的 id；fields：校验没过的字段名（如 "code"、"capacityMax"）；count / at：tooSmall 时超出的预订数和最早一个的开始时间。 */
export type TablesActionResult = { ok: true; id?: number } | { ok: false; error: TablesActionError; fields?: string[]; count?: number; at?: number };

/** 已知的业务错误 → 操作结果；其他错误原样抛出（交给出错页和日志）。 */
export function tablesActionError(e: unknown): TablesActionResult {
  if (e instanceof z.ZodError) return { ok: false, error: "invalid", fields: [...new Set(e.issues.map((i) => i.path.join(".")))] };
  if (e instanceof TableCodeTakenError) return { ok: false, error: "codeTaken" };
  if (e instanceof AreaNotEmptyError) return { ok: false, error: "notEmpty" };
  if (e instanceof TableSpotInvalidError) return { ok: false, error: "spotTaken" };
  if (e instanceof LayoutFullError) return { ok: false, error: "layoutFull" };
  if (e instanceof TableHasUpcomingBlocksError) return { ok: false, error: "hasUpcoming" };
  if (e instanceof TableHasLiveSessionError) return { ok: false, error: "hasLiveSession" };
  if (e instanceof TableArchivedError) return { ok: false, error: "archived" };
  if (e instanceof TableTooSmallError) return { ok: false, error: "tooSmall", count: e.count, at: e.earliestAt.getTime() };
  // 区域、桌台不存在（含别家门店的），或门店本身不存在
  if (e instanceof AreaNotFoundError || e instanceof TableNotFoundError || isForeignKeyViolation(e)) return { ok: false, error: "notFound" };
  throw e;
}
