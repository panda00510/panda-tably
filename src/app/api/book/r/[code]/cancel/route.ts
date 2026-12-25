import { clientIp } from "@/lib/client-ip";
import { jsonPost } from "@/lib/json-route";
import { cancelByGuest, checkPublicLookup, isPublicCode } from "@/modules/reservation";

// 客人自助取消（D28）。编号就是凭证；按 IP 限流（和确认页同一个桶）。已经取消的再点一次也算成功，不重复发通知。
export async function POST(request: Request, ctx: RouteContext<"/api/book/r/[code]/cancel">) {
  const { code } = await ctx.params;
  return jsonPost(request, async () => {
    if (!isPublicCode(code)) return { ok: false, reason: "not_found" };
    if (!checkPublicLookup(clientIp(request.headers)).ok) return { ok: false, reason: "rate_limited" };
    return cancelByGuest(code);
  });
}
