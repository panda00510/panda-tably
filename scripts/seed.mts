// 开发用示例数据：pnpm db:seed。可重复执行，不会产生重复数据。
// 每个模块自带 seed 函数，这里只负责按依赖顺序调用（后续模块的种子数据在这里依次接上）。
import { pool } from "@/lib/db";
import { seedStaff } from "@/modules/auth";
import { seedBranches } from "@/modules/branches";
import { seedTables } from "@/modules/branch-tables";
import { seedTaxRules } from "@/modules/billing";
import { seedMenu } from "@/modules/hq-menu";

// 生产环境默认拒绝：seed 会把演示账号的密码重置成公开的测试密码。确实要在生产库里跑（例如临时的预发布环境）才加 --allow-production。
if (process.env.NODE_ENV === "production") {
  if (!process.argv.includes("--allow-production")) {
    console.error("Refusing to seed with NODE_ENV=production (it resets demo staff passwords to a public test password). Pass --allow-production to override; to create a real admin use `pnpm staff:create`.");
    process.exit(1);
  }
  console.warn("WARNING: seeding with NODE_ENV=production (--allow-production). Demo staff now have the public test password; remove them before real use.");
}

try {
  const slugs = await seedBranches();
  console.log(`Seeded branches: ${slugs.join(", ")}`);
  const tables = await seedTables();
  console.log(tables ? `Seeded tables: ${tables}` : "Tables already exist, left as is");
  const taxGroups = await seedTaxRules();
  console.log(taxGroups ? `Seeded tax rules: ${taxGroups} group(s)` : "Tax rules already exist, left as is");
  const staff = await seedStaff();
  const menu = await seedMenu();
  console.log(menu ? `Seeded menu: ${menu} items` : "Menu already has data, left as is");
  console.log(`Seeded staff (password in src/modules/auth/seed.ts): ${staff.join(", ")}`);
} finally {
  await pool.end();
}
