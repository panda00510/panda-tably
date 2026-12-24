import { z } from "zod";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { TableNotFoundError, type Floor, type FloorActionError, type FloorActionResult } from "@/modules/branch-tables";
import { RequestNotFoundError } from "./requests";
import { BlockNotUsableError, getFloor, SessionNotFoundError, SessionStateError, StayTooLongError, TableBookedError, TableInUseError } from "./service";

type Failure = Omit<Extract<FloorActionResult, { ok: false }>, "floor">;

/** 已知的业务错误 → 操作结果；其他错误原样抛出（交给出错页和日志）。 */
export function floorActionError(e: unknown): Failure {
  if (e instanceof z.ZodError) return { ok: false, error: "invalid" };
  if (e instanceof TableInUseError) return { ok: false, error: "inUse", inUse: e.state };
  if (e instanceof TableBookedError) return { ok: false, error: "booked", startsAt: e.startsAt?.getTime() ?? null };
  if (e instanceof StayTooLongError) return { ok: false, error: "tooLong" };
  if (e instanceof SessionStateError) return { ok: false, error: "badState" };
  if (e instanceof TableNotFoundError || e instanceof SessionNotFoundError || e instanceof BlockNotUsableError || e instanceof RequestNotFoundError || isForeignKeyViolation(e)) return { ok: false, error: "notFound" };
  throw e;
}

export type { FloorActionError };

/**
 * 看板上一次操作：执行、翻译业务错误，并无论成败都带回最新的桌态，界面直接用它覆盖乐观更新的结果。
 * 调用方（server action）负责先查权限。load：取桌态的函数，默认 getFloor；要带上预订客人信息时传 reservation 模块的 getStaffFloor。
 */
export async function runFloorAction(
  branchId: number,
  op: () => Promise<unknown>,
  load: (branchId: number) => Promise<Floor> = getFloor,
): Promise<FloorActionResult> {
  let failure: Failure | null = null;
  try {
    await op();
  } catch (e) {
    failure = floorActionError(e);
  }
  const floor = await load(branchId);
  return failure ? { ...failure, floor } : { ok: true, floor };
}
