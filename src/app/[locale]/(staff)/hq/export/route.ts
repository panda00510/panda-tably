import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { defaultTimeZone } from "@/i18n/formats";
import { routing } from "@/i18n/routing";
import { getCurrentStaff, hasRole } from "@/modules/auth";
import { getDashboard } from "../_dashboard/dashboard";
import { exportCsv, exportFilename, type ExportLabels } from "../_dashboard/export";
import { EXPORT_KINDS } from "../_dashboard/export-href";
import { PRESETS, resolveRange, todayIn } from "../_dashboard/range";

// 总部看板的 CSV 导出（M6.6）：GET /hq/export?kind=daily|branches|ledger|dishes&range=7d|today|30d|custom[&from=&to=]。
// 路径在 proxy 的 /hq 拦截范围内（非总部账号得到 403 页面），这里仍自己再查一次登录和角色；数据函数里还有一道。
// 范围走和看板同一套 resolveRange 规则；看板会把不合法的范围悄悄换成近 7 天，下载不行（文件内容和请求不一致会误导），所以直接 400。
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: RouteContext<"/[locale]/hq/export">) {
  const staff = await getCurrentStaff();
  if (!staff) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  if (!hasRole(staff, "hq_admin")) return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });

  const params = new URL(request.url).searchParams;
  const kind = EXPORT_KINDS.find((k) => k === params.get("kind"));
  if (!kind) return Response.json({ error: "invalid_kind" }, { status: 400, headers: NO_STORE });
  const now = new Date();
  const range = resolveRange({ range: params.get("range") ?? undefined, from: params.get("from") ?? undefined, to: params.get("to") ?? undefined }, todayIn(defaultTimeZone, now));
  // 认不出的 range 值 resolveRange 会当成近 7 天、不带 problem，这里单独拦。
  const unknownPreset = params.has("range") && !PRESETS.some((p) => p === params.get("range"));
  if (unknownPreset || range.problem) return Response.json({ error: range.problem === "tooLong" ? "range_too_long" : "invalid_range" }, { status: 400, headers: NO_STORE });

  const { locale: raw } = await ctx.params;
  const locale = hasLocale(routing.locales, raw) ? raw : routing.defaultLocale;
  const [data, t] = await Promise.all([getDashboard(range, locale, now), getTranslations({ locale, namespace: "Dashboard.export.columns" })]);
  const labels = Object.fromEntries(COLUMN_KEYS.map((k) => [k, t(k)])) as ExportLabels;

  return new Response(exportCsv(kind, data, labels), {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(kind, range)}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const COLUMN_KEYS = [
  "day", "branch", "timeZone", "status", "active", "paused", "tables", "tradingDays", "revenue", "subtotal", "charges", "paidBills", "covers", "seatings",
  "bookings", "arrivals", "noShows", "cancelled", "noShowRate", "cancelRate", "turnover", "spendPerCover", "dish", "quantity", "dishRevenue",
] as const satisfies readonly (keyof ExportLabels)[];
