import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import type { WeeklyPeriod } from "./hours";
import { branches, brandSettings } from "./schema";
import { replaceWeeklyHours } from "./service";

const daily = (opensAt: string, closesAt: string, days = [1, 2, 3, 4, 5, 6, 7]): WeeklyPeriod[] =>
  days.map((weekday) => ({ weekday, opensAt, closesAt }));

// 两家示例门店：一家午市 + 晚市的常规店，一家周五周六营业到凌晨 2 点的夜宵店（演示跨午夜）。
const demoBranches = [
  {
    slug: "chinatown",
    name: { en: "Panda Tably Chinatown", zh: "熊猫餐桌 牛车水店" },
    address: { en: "Smith Street, Chinatown, Singapore", zh: "新加坡牛车水史密斯街" },
    phone: "+65 6000 0001",
    hours: [...daily("11:30", "14:30"), ...daily("17:30", "22:00")],
  },
  {
    slug: "tanjong-pagar",
    name: { en: "Panda Tably Tanjong Pagar", zh: "熊猫餐桌 丹戎巴葛店" },
    address: { en: "Tanjong Pagar Road, Singapore", zh: "新加坡丹戎巴葛路" },
    phone: "+65 6000 0002",
    hours: [...daily("11:30", "23:00", [1, 2, 3, 4]), ...daily("11:30", "02:00", [5, 6]), ...daily("11:30", "22:00", [7])],
  },
];

/** 可重复执行：按 slug upsert 门店，整周替换营业时段。 */
export async function seedBranches() {
  await db
    .insert(brandSettings)
    .values({ brandId: CURRENT_BRAND_ID, defaultLocale: "en", supportedLocales: ["en", "zh"] })
    .onConflictDoUpdate({ target: brandSettings.brandId, set: { defaultLocale: "en", supportedLocales: ["en", "zh"] } });

  for (const { hours, ...data } of demoBranches) {
    const [row] = await db
      .insert(branches)
      .values({ ...data, brandId: CURRENT_BRAND_ID })
      .onConflictDoUpdate({ target: [branches.brandId, branches.slug], set: data })
      .returning({ id: branches.id });
    await replaceWeeklyHours(row!.id, hours);
  }
  return demoBranches.map((b) => b.slug);
}
