import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { dateInput, isDbId } from "@/lib/input";
import { canAccessBranch, getCurrentStaff, hasRole } from "@/modules/auth";
import { PAYMENT_METHODS } from "@/modules/billing";
import { getBranch } from "@/modules/branches";
import { CANCEL_REASONS } from "@/modules/qr-ordering";
import { CLOSING_LABELS, closingCsv, type ClosingLabels } from "../export";
import { loadClosing } from "../load";

// 日结 CSV：GET /branch/<id>/closing/export?date=YYYY-MM-DD。proxy 已按路径拦过，这里自己再查一次。
// 页面遇到坏日期会换成今天，下载不行（文件内容和请求不一致会误导）：直接 400。
const NO_STORE = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers: NO_STORE });

export async function GET(request: Request, ctx: RouteContext<"/[locale]/branch/[branchId]/closing/export">) {
  const staff = await getCurrentStaff();
  if (!staff) return fail("unauthorized", 401);
  const { locale: rawLocale, branchId: rawId } = await ctx.params;
  const branchId = Number(rawId);
  if (!hasRole(staff, "branch_manager") || !canAccessBranch(staff, branchId)) return fail("forbidden", 403);
  if (!isDbId(branchId) || !(await getBranch(branchId))) return fail("not_found", 404);

  const date = new URL(request.url).searchParams.get("date");
  if (date !== null && !dateInput.safeParse(date).success) return fail("invalid_date", 400);
  const data = await loadClosing(branchId, date);
  if (date !== null && data.date !== date) return fail("invalid_date", 400); // 将来的日期

  const locale = hasLocale(routing.locales, rawLocale) ? rawLocale : routing.defaultLocale;
  const t = await getTranslations({ locale });
  const labels: ClosingLabels = {
    ...(Object.fromEntries(CLOSING_LABELS.map((k) => [k, t(`Closing.csv.${k}`)])) as Record<(typeof CLOSING_LABELS)[number], string>),
    methods: Object.fromEntries(PAYMENT_METHODS.map((m) => [m, t(`Billing.methods.${m}`)])) as ClosingLabels["methods"],
    reasons: Object.fromEntries(CANCEL_REASONS.map((r) => [r, t(`CancelReason.${r}`)])) as ClosingLabels["reasons"],
  };

  return new Response(closingCsv(data, labels, locale), {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="panda-tably-closing_${branchId}_${data.date}.csv"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
