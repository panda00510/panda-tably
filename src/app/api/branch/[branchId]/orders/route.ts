import { isDbId } from "@/lib/input";
import { jsonPost, jsonResponse } from "@/lib/json-route";
import { canAccessBranch, getCurrentStaff, hasRole } from "@/modules/auth";
import { listStaffOrders, staffOrderInput, submitStaffOrder, type StaffOrderInput, type StaffOrderResult, type StaffOrdersView } from "@/modules/qr-ordering";

// 桌台面板「已点的菜」的轮询接口（?session=<id>）。不用 server action 轮询：Next 会把它排队串行，卡住别的操作。
// 不在 proxy 的路径拦截范围内（/api 被跳过），所以这里自己查登录和门店权限。
// 返回 JSON，不缓存；未登录 401，不是本店员工 403；别店的、不存在的会话返回空列表。
export async function GET(request: Request, ctx: RouteContext<"/api/branch/[branchId]/orders">) {
  const noStore = { "Cache-Control": "no-store" };
  const staff = await getCurrentStaff();
  if (!staff) return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  const branchId = Number((await ctx.params).branchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0 || !canAccessBranch(staff, branchId))
    return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const sessionId = Number(new URL(request.url).searchParams.get("session"));
  const view: StaffOrdersView = {
    orders: isDbId(sessionId) ? await listStaffOrders(branchId, sessionId) : [],
    canCancelServed: hasRole(staff, "branch_manager"),
  };
  return Response.json(view, { headers: noStore });
}

// 员工代点（D35，M12）。可中断的接口，不用 server action：原因同客人点单页。登录和门店权限在这里查（/api 不经过 proxy），
// 下单人取会话里的员工，不认请求里带的任何身份。同一个幂等键只下一次，超时后、刷新后原样重发都安全。
export async function POST(request: Request, ctx: RouteContext<"/api/branch/[branchId]/orders">) {
  const branchId = Number((await ctx.params).branchId);
  return jsonPost(request, async (body) => {
    const staff = await getCurrentStaff();
    if (!staff) return jsonResponse({ error: "unauthorized" }, 401);
    if (!isDbId(branchId) || !canAccessBranch(staff, branchId)) return jsonResponse({ error: "forbidden" }, 403);
    const { sessionId, ...input } = (body ?? {}) as { sessionId?: unknown };
    if (!isDbId(sessionId) || !staffOrderInput.safeParse(input).success) return { ok: false, reason: "invalid" } satisfies StaffOrderResult;
    return submitStaffOrder(branchId, sessionId, input as StaffOrderInput, staff.id);
  });
}
