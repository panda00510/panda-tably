import { answerHandshake, applyStatusCallback, authorizeWebhook, isWebhookConfigured, readBodyCapped } from "@/modules/notifications";

// WhatsApp 入站状态回调。薄壳：没配置密钥 → 503；读请求体（有大小上限）→ 验签或验共享密钥 → 处理。逻辑都在 notifications 模块。
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  if (!isWebhookConfigured()) return Response.json({ error: "webhook not configured" }, { status: 503, headers: noStore });
  const raw = await readBodyCapped(request);
  if (!raw) return Response.json({ error: "payload too large" }, { status: 413, headers: noStore });
  const denied = authorizeWebhook(request.headers, raw);
  if (denied) return Response.json({ error: denied.error }, { status: denied.status, headers: noStore });
  const { status, body } = await applyStatusCallback(raw.toString("utf8"));
  return Response.json(body, { status, headers: noStore });
}

// Meta 配置回调地址时的验证握手：hub.verify_token 对上就原样返回 hub.challenge。
export async function GET(request: Request) {
  const r = answerHandshake(new URL(request.url).searchParams);
  if (r.status !== 200) return new Response(null, { status: r.status, headers: noStore });
  return new Response(r.challenge, { status: 200, headers: { ...noStore, "Content-Type": "text/plain; charset=utf-8" } });
}
