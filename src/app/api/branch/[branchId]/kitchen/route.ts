import { canAccessBranch, getCurrentStaff } from "@/modules/auth";
import { listKitchenTickets } from "@/modules/qr-ordering";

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
