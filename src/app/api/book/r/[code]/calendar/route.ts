import { getTranslations } from "next-intl/server";
import { localize } from "@/i18n/localized-text";
import { routing, type Locale } from "@/i18n/routing";
import { clientIp } from "@/lib/client-ip";
import { buildIcs, checkPublicLookup, confirmationUrl, getReservationByPublicCode } from "@/modules/reservation";

// 确认页的「加到日历」。和确认页同一个凭证（公开编号）和限流；只有还有效的预订能下载。?lang= 决定文字语种。
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: RouteContext<"/api/book/r/[code]/calendar">) {
  if (!checkPublicLookup(clientIp(request.headers)).ok) return new Response(null, { status: 429, headers: noStore });
  const { code } = await ctx.params;
  const r = await getReservationByPublicCode(code);
  if (!r || r.status !== "confirmed") return new Response(null, { status: 404, headers: noStore });

  const lang = new URL(request.url).searchParams.get("lang");
  const locale = routing.locales.includes(lang as Locale) ? (lang as Locale) : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: "Booking" });
  const branch = localize(r.branch.name, locale);
  const url = confirmationUrl(code);
  const body = buildIcs({
    uid: `${code}@panda-tably`,
    sequence: r.guestChanges,
    start: r.startAt,
    end: r.endAt,
    now: new Date(),
    summary: t("ics.title", { branch, guests: t("guestCount", { count: r.partySize }) }),
    location: [branch, localize(r.branch.address, locale)].filter(Boolean).join(", "),
    description: [t("success.forName", { name: r.guestName }), r.branch.phone, url && t("ics.link", { url })].filter(Boolean).join("\n"),
    url,
  });
  return new Response(body, {
    headers: { ...noStore, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="panda-tably-booking.ics"' },
  });
}
