// 端到端冒烟（pnpm e2e）的数据准备：把专用库 panda_tably_e2e 迁移到最新、灌示例数据、建 e2e 员工。
// 只由 e2e/global-setup.ts 调用；环境变量 DATABASE_URL 必须指向 panda_tably_e2e（指到别的库直接拒绝，绝不碰开发库）。
// 员工密码来自 E2E_PASSWORD（global-setup 现场随机生成），不落盘、不打印。
import { writeFileSync } from "node:fs";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "@/lib/db";
import { createStaff } from "@/modules/auth";
import { createArea, createTable, seedTables } from "@/modules/branch-tables";
import { createBranch, updateBranch, getActiveBranchBySlug, replaceWeeklyHours, seedBranches } from "@/modules/branches";
import { seedTaxRules } from "@/modules/billing";
import { seedMenu } from "@/modules/hq-menu";
import { updateBookingRules } from "@/modules/reservation";
import { seedDemo } from "./demo-data.mjs";

const { DATABASE_URL = "", E2E_PASSWORD, E2E_META_FILE } = process.env;
if (!/^\/panda_tably_e2e(_\d)?$/.test(new URL(DATABASE_URL).pathname)) throw new Error("e2e-prepare 只能连 panda_tably_e2e（或分片用的 panda_tably_e2e_N）");
if (!E2E_PASSWORD || !E2E_META_FILE) throw new Error("缺少 E2E_PASSWORD / E2E_META_FILE");

try {
  await migrate(db, { migrationsFolder: "./drizzle" });
  // 和时钟无关：测试门店都放在「现在大约是上午 10 点」的固定偏移时区，任何时刻跑，当天都有足够的订座时间格。
  // Etc/GMT 的符号是反的（Etc/GMT-8 = UTC+8）。只动 e2e 库。
  const ahead = ((10 - new Date().getUTCHours() + 36) % 24) - 12; // -12..11
  const timezone = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
  // 验收 / 无障碍用例要一家「周五晚高峰」的门店：和 pnpm demo 同一套现场，单独建店，不影响别的用例。
  // 先造它（里面的 seedBranches 会把示例门店的营业时间重置），再做下面对 chinatown 的调整。
  const busy = await createBranch({ slug: "e2e-busy", name: { en: "E2E Busy", zh: "忙时测试店" }, timezone });
  await seedDemo({ slug: busy.slug, otherSlug: null, password: E2E_PASSWORD });
  // 不调 seedStaff：它会建带公开测试密码的演示账号，e2e 库里也不要。
  await seedBranches();
  await seedTables();
  await seedTaxRules();
  await seedMenu();

  const branch = await getActiveBranchBySlug("chinatown");
  if (!branch) throw new Error("种子门店 chinatown 不存在");
  await updateBranch(branch.id, { name: branch.name, address: branch.address, phone: branch.phone, timezone });

  // 双浏览器和断网用例用：只有一张桌的门店（「最后一张桌」就是它）。
  const race = await createBranch({ slug: "e2e-race", name: { en: "E2E One Table", zh: "单桌测试店" }, timezone });
  const { id: areaId } = await createArea(race.id, { name: { en: "Room", zh: "大厅" } });
  await createTable(race.id, { areaId, code: "R1", capacityMax: 4 });
  await seedTaxRules(); // 新建的这家也要有税费规则才能出账单

  // 让「订座 → 当场入座」在任何时刻都能跑：全周 00:00–23:59 营业；提前量 0；每 5 分钟一格、用餐 15 分钟、无清台缓冲，
  // 这样「现在之后的几格」都在十几分钟内（入座最早可提前 60 分钟），当天剩的格子一直够（见上面的时区）。
  for (const id of [branch.id, race.id]) {
    await replaceWeeklyHours(
      id,
      [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "00:00", closesAt: "23:59" })),
    );
    await updateBookingRules(id, { slotMinutes: 5, durationMinutes: 15, minLeadMinutes: 0, maxDaysAhead: 30, minParty: 1, maxParty: 10, turnoverMinutes: 0 });
  }

  // 每个角色一个账号；员工自己的语种偏好决定登录后的界面语种，所以中英各一个经理。
  for (const [email, name, role, locale, branchId] of [
    ["e2e.manager.en@panda.test", "E2E Manager EN", "branch_manager", "en", branch.id],
    ["e2e.manager.zh@panda.test", "E2E 经理 ZH", "branch_manager", "zh", branch.id],
    ["e2e.admin@panda.test", "E2E HQ Admin", "hq_admin", "en", null],
  ] as const) {
    await createStaff({ email, name, role, locale, branchId, password: E2E_PASSWORD });
  }
  writeFileSync(E2E_META_FILE, JSON.stringify({ branchId: branch.id, busyBranchId: busy.id, raceBranchId: race.id, timeZone: timezone }));
  console.log("e2e 数据库已准备好");
} finally {
  await pool.end();
}
