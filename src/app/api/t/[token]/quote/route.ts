import { clientIp } from "@/lib/client-ip";
import { calculateBill, getTaxRules, MAX_SUBTOTAL_CENTS, MissingTaxRulesError } from "@/modules/billing";
import { withGuestSession } from "@/modules/qr-ordering";

// 「这些菜含服务费和税大概多少」：?cents= 是小计。和结账用同一套税费规则和计算（billing），客户端只管显示。
// 放在 app 层拼：billing 依赖 qr-ordering，反过来引用会成环。
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: RouteContext<"/api/t/[token]/quote">) {
  const cents = Number(new URL(request.url).searchParams.get("cents"));
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_SUBTOTAL_CENTS) return Response.json({ error: "invalid" }, { status: 400, headers: noStore });

  const r = await withGuestSession((await ctx.params).token, clientIp(request.headers), "read", async ({ branchId }) => {
    try {
      return { ok: true as const, quote: calculateBill(cents, await getTaxRules(branchId, "dine_in")) };
    } catch (e) {
      // 门店没配税费：不编一个总价出来，页面只显示小计。
      if (e instanceof MissingTaxRulesError) return { ok: true as const, quote: null };
      throw e;
    }
  });
  if (r.ok) return Response.json({ quote: r.quote }, { headers: noStore });
  return Response.json({ error: r.reason }, { status: r.reason === "rate_limited" ? 429 : 410, headers: noStore });
}
