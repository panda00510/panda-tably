import { clientIp } from "@/lib/client-ip";
import { guestPoll } from "@/modules/qr-ordering";

// 食客点单页的同桌同步接口（每 4 秒一次）。公开：靠 token 找开着的会话，限流在 guestPoll 里（按 token 和 IP）。
// ?s= 是页面打开时那一拨客人的会话凭据，桌上换了一拨客人后对不上就当作已关台。
// 不用 server action 轮询：Next 会把 server action 排队串行，轮询会卡在下单后面。
// 桌没开台 / 已关台 / token 无效统一返回 410，客户端据此切到结束页。
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: RouteContext<"/api/t/[token]/state">) {
  const sessionKey = new URL(request.url).searchParams.get("s") ?? undefined;
  const r = await guestPoll((await ctx.params).token, clientIp(request.headers), sessionKey);
  if (r.ok) return Response.json({ state: r.state }, { headers: noStore });
  if (r.reason === "rate_limited")
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...noStore, "Retry-After": String(r.retryAfterSeconds) } });
  return Response.json({ error: "closed" }, { status: 410, headers: noStore });
}
