import { dateInput } from "@/lib/input";
import { canAccessBranch, getCurrentStaff } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { getReservationBoard } from "@/modules/reservation";

// 订座管理页的轮询接口（?date=YYYY-MM-DD，不传或写错就是当前营业日）。
// 不在 proxy 的路径拦截范围内（/api 被跳过），所以这里自己查登录和门店权限。返回 JSON，不缓存；未登录 401，不是本店员工 403。
export async function GET(request: Request, ctx: RouteContext<"/api/branch/[branchId]/reservations">) {
  const noStore = { "Cache-Control": "no-store" };
  const staff = await getCurrentStaff();
  if (!staff) return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  const branchId = Number((await ctx.params).branchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0 || !canAccessBranch(staff, branchId))
    return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const branch = await getBranch(branchId);
  if (!branch) return Response.json({ error: "not_found" }, { status: 404, headers: noStore });
  const date = dateInput.optional().catch(undefined).parse(new URL(request.url).searchParams.get("date") ?? undefined);
  return Response.json(await getReservationBoard(branch, date), { headers: noStore });
}
