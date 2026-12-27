import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { db } from "@/lib/db";
import { requireRole } from "@/modules/auth";
import { getChargeTotalsByBranch, getPaidSessionIds, getRevenueByBranchDay } from "@/modules/billing";
import { countActiveTablesByBranch } from "@/modules/branch-tables";
import { getBusinessDays, listBranches } from "@/modules/branches";
import { getDishSales, getSessionStatsByBranchDay } from "@/modules/qr-ordering";
import { getBookingStatsByBranchDay } from "@/modules/reservation";
import { buildDashboard, type Dashboard } from "./compose";
import type { DateRange } from "./range";

/**
 * 总部经营看板的数据（M5.2）：app 层把各模块自己的聚合查询拼起来，不跨模块读表。
 * 只有总部管理员能调用——这里再查一次权限（proxy 之外的第二道），因为数据函数可能被别的页面复用。
 * 每家门店按自己的时区和营业时间把日期范围换成一天一个营业日窗口（跨午夜那截算在开门那天，和日结、订座同一口径）。
 */
export async function getDashboard(range: DateRange, locale: Locale, now = new Date()): Promise<Dashboard> {
  await requireRole("hq_admin");
  const branches = await listBranches({ includeInactive: true });
  const windows = (
    await Promise.all(branches.map(async (b) => (await getBusinessDays(b, range.from, range.to)).map((d) => ({ branchId: b.id, timeZone: b.timezone, ...d }))))
  ).flat();
  const [{ revenue, charges }, bookings, sessions, tables, dishes] = await Promise.all([
    // 营业额和费用分项在同一个只读快照里读（和日结一样）：读到一半有人收款，两边不会对不上。
    db.transaction(async (tx) => ({ revenue: await getRevenueByBranchDay(windows, tx), charges: await getChargeTotalsByBranch(windows, tx) }), {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    }),
    getBookingStatsByBranchDay(windows, now),
    getSessionStatsByBranchDay(windows),
    countActiveTablesByBranch(),
    getPaidSessionIds(windows).then(getDishSales),
  ]);
  return buildDashboard(
    range,
    branches.map((b) => ({ id: b.id, name: localize(b.name, locale), timeZone: b.timezone, isActive: b.isActive })),
    { revenue, charges, bookings, sessions, tables, dishes: dishes.map((d) => ({ ...d, name: localize(d.name, locale) })) },
  );
}
