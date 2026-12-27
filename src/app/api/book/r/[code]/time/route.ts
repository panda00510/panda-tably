import { z } from "zod";
import { clientIp } from "@/lib/client-ip";
import { jsonPost } from "@/lib/json-route";
import { changeTimeByGuest, checkPublicLookup, isPublicCode } from "@/modules/reservation";

// 客人自助改时间（D28）。编号就是凭证；按 IP 限流（和确认页同一个桶）。已经是目标时间再改一次也算成功，不计次、不重复发通知。
// 只认本世纪（同 dateInput）：年份离谱时后面的日期运算会抛错。
const input = z.object({ startAt: z.iso.datetime({ offset: true }).startsWith("20") });

export async function POST(request: Request, ctx: RouteContext<"/api/book/r/[code]/time">) {
  const { code } = await ctx.params;
  return jsonPost(request, async (body) => {
    if (!isPublicCode(code)) return { ok: false, reason: "not_found" };
    const parsed = input.safeParse(body);
    if (!parsed.success) return { ok: false, reason: "slot_unavailable" };
    if (!checkPublicLookup(clientIp(request.headers)).ok) return { ok: false, reason: "rate_limited" };
    return changeTimeByGuest(code, new Date(parsed.data.startAt)); // 时刻序列化成 ISO 字符串
  });
}
