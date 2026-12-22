import { z } from "zod";
import { dateInput } from "@/lib/input";
import { clientIp } from "@/lib/client-ip";
import { createRateLimiter } from "@/lib/rate-limit";
import { getActiveBranchBySlug } from "@/modules/branches";
import { getBranchAvailability, getNextAvailableDates } from "@/modules/reservation";

// 食客订座页取可订时段。公开接口（/api 不经过 proxy 的员工鉴权，也不需要）：只读、不返回桌号和他人信息。
// 尽力而为的按 IP 限流（进程内存，见 lib/rate-limit.ts）：每分钟 120 次足够手动翻日期，挡不住分布式刷，但读操作无副作用。
const limiter = createRateLimiter({ limit: 120, windowMs: 60_000 });
const noStore = { "Cache-Control": "no-store" };

const query = z.object({ date: dateInput, party: z.coerce.number().int().min(1).max(100) });

export async function GET(request: Request, ctx: RouteContext<"/api/book/[slug]/slots">) {
  const ip = clientIp(request.headers);
  const limited = ip ? limiter(`slots:${ip}`) : null;
  if (limited && !limited.ok) {
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...noStore, "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)) } });
  }

  const url = new URL(request.url);
  const parsed = query.safeParse({ date: url.searchParams.get("date"), party: url.searchParams.get("party") });
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400, headers: noStore });

  const branch = await getActiveBranchBySlug((await ctx.params).slug);
  if (!branch) return Response.json({ error: "not_found" }, { status: 404, headers: noStore });

  const { date, party } = parsed.data;
  const slots = await getBranchAvailability(branch.id, date, party);
  // 当天没有时才去找后面有空位的日子（要多扫几天，只在需要时算）。
  const nextDates = slots.length === 0 ? await getNextAvailableDates(branch.id, date, party) : [];
  return Response.json({ slots: slots.map((s) => s.toISOString()), nextDates }, { headers: noStore });
}
