import { clientIp } from "@/lib/client-ip";
import { jsonPost, jsonResponse } from "@/lib/json-route";
import { guestAddLine, guestChangeQuantity, guestRequest, guestSetQuantity, guestSubmit } from "@/modules/qr-ordering";

// 食客点单页的写请求（M12）。公开接口（/api 不经过 proxy 的员工鉴权，也不需要）：每个 guest* 函数用 token 重新解析出开着的会话、
// 校验入参并限流；请求里没有 sessionId。用可中断的接口而不是 server action：后者在浏览器端排队、没有超时，一个卡住后面全发不出去。
// 请求体里的 sessionKey 是页面打开时那一拨客人的会话凭据：换了一拨客人后旧页面的操作一律 closed。

type Op = (token: string, ip: string | undefined, body: Record<string, unknown>, sessionKey: string) => Promise<unknown>;

const OPS: Record<string, Op> = {
  add: (token, ip, b, key) => guestAddLine(token, ip, b.input, key),
  "set-quantity": (token, ip, b, key) => guestSetQuantity(token, ip, b.lineId, b.quantity, key),
  "change-quantity": (token, ip, b, key) => guestChangeQuantity(token, ip, b.lineId, b.delta, b.changeKey, key),
  submit: (token, ip, b, key) => guestSubmit(token, ip, b.input, key),
  service: (token, ip, b, key) => guestRequest(token, ip, b.kind, b.on, key),
};

export async function POST(request: Request, ctx: RouteContext<"/api/t/[token]/[op]">) {
  const { token, op } = await ctx.params;
  if (!Object.hasOwn(OPS, op)) return jsonResponse({ error: "not_found" }, 404);
  return jsonPost(request, (raw) => {
    const body = (raw ?? {}) as Record<string, unknown>;
    // 会话凭据必须带：guest* 收到 undefined 会跳过这项检查，所以缺了或类型不对一律当「对不上」。
    return OPS[op]!(token, clientIp(request.headers), body, typeof body.sessionKey === "string" ? body.sessionKey : "");
  });
}
