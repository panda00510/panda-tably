import { clientIp } from "@/lib/client-ip";
import { getBill } from "@/modules/billing";
import { getEndedVisit, guestLimit } from "@/modules/qr-ordering";

// 结束页的实收：要同时拿得出桌上的码和那一拨客人的会话凭据（?s=），只给合计和费用，不给菜品和任何个人信息。
// 没付款就关台的（免单等）paid 为 null。这一餐换到了别的桌、还没结束时只给 movedTo（新桌号）。
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: RouteContext<"/api/t/[token]/receipt">) {
  const { token } = await ctx.params;
  if (!guestLimit("read", token, clientIp(request.headers)).ok) return Response.json({ error: "rate_limited" }, { status: 429, headers: noStore });
  const visit = await getEndedVisit(token, new URL(request.url).searchParams.get("s"));
  if (!visit) return Response.json({ error: "not_found" }, { status: 404, headers: noStore });
  if ("movedTo" in visit) return Response.json(visit, { headers: noStore });
  const bill = await getBill(visit.branchId, visit.sessionId);
  const paid =
    bill?.status === "paid"
      ? { subtotalCents: bill.subtotalCents, charges: bill.charges.map(({ name, rateBp, amountCents }) => ({ name, rateBp, amountCents })), totalCents: bill.totalCents }
      : null;
  return Response.json({ paid }, { headers: noStore });
}
