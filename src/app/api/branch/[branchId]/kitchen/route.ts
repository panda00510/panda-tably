import { dbId, isDbId } from "@/lib/input";
import { jsonPost, jsonResponse } from "@/lib/json-route";
import { canAccessBranch, getCurrentStaff } from "@/modules/auth";
import {
  acknowledgeCancellations,
  listKitchenTickets,
  markBatchServed,
  markLineServed,
  undoBatchServed,
  undoLineServed,
  type KitchenActionResult,
  type KitchenOpResult,
} from "@/modules/qr-ordering";
import { z } from "zod";

// 出单列表的轮询接口。不在 proxy 的路径拦截范围内（/api 被跳过），所以这里自己查登录和门店权限。
// 返回 JSON，不缓存；未登录 401，不是本店员工 403。
export async function GET(_request: Request, ctx: RouteContext<"/api/branch/[branchId]/kitchen">) {
  const noStore = { "Cache-Control": "no-store" };
  const staff = await getCurrentStaff();
  if (!staff) return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  const branchId = Number((await ctx.params).branchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0 || !canAccessBranch(staff, branchId))
    return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
  return Response.json(await listKitchenTickets(branchId), { headers: noStore });
}

// 订单行 / 批次 id 来自浏览器，不可信：门店范围由 service 按 branchId 限定（别店的一律「不存在」）。
const command = z.discriminatedUnion("op", [
  z.object({ op: z.enum(["markServed", "undo", "serveLine", "undoLine"]), id: dbId }),
  z.object({ op: z.literal("acknowledge"), id: dbId, upTo: dbId }),
]);

function run(branchId: number, c: z.infer<typeof command>): Promise<KitchenOpResult> {
  if (c.op === "acknowledge") return acknowledgeCancellations(branchId, c.id, c.upTo);
  return { markServed: markBatchServed, undo: undoBatchServed, serveLine: markLineServed, undoLine: undoLineServed }[c.op](branchId, c.id);
}

// 出单页的操作（出菜 / 撤销 / 知道了）。可中断的接口，不用 server action：server action 在浏览器里排队、没有超时，
// 一个没回应，后面所有菜都点不出去。出单是现场操作，本店所有员工都能做。操作全是「设为」，超时后重点一次不会反向。
// 无论成败都带回最新的列表，界面直接用它覆盖乐观更新的结果。
export async function POST(request: Request, ctx: RouteContext<"/api/branch/[branchId]/kitchen">) {
  const branchId = Number((await ctx.params).branchId);
  return jsonPost(request, async (body) => {
    const staff = await getCurrentStaff();
    if (!staff) return jsonResponse({ error: "unauthorized" }, 401);
    if (!isDbId(branchId) || !canAccessBranch(staff, branchId)) return jsonResponse({ error: "forbidden" }, 403);
    const parsed = command.safeParse(body);
    const result = parsed.success ? await run(branchId, parsed.data) : ({ ok: false, reason: "invalid" } as const);
    const state = await listKitchenTickets(branchId);
    return (result.ok ? { ok: true, changed: result.changed, state } : { ok: false, reason: result.reason, state }) satisfies KitchenActionResult;
  });
}
