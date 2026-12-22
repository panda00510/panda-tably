// 把数据库迁移到最新（drizzle/ 里的迁移文件）。启动：pnpm db:migrate；compose.prod.yaml 的 migrate 服务和 Windows 的 update.ps1 也走这里。
// 不用 drizzle-kit migrate：它失败时只返回退出码 1、什么也不打印（部署演练时密码不对也看不出原因）。两者用的是同一个迁移器和同一张迁移记录表。
import { EnvError, getEnv } from "@/lib/env";

try {
  const env = getEnv();
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  // 自己连库，不用应用的连接池：那边的语句 / 锁超时（src/lib/db）会把大表上耗时的迁移掐断。
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
    console.log("数据库迁移完成");
  } finally {
    await pool.end();
  }
} catch (e) {
  // drizzle 的外层错误只有「Failed query: …」，真正原因（密码不对、连不上、SQL 冲突）在 cause 里。
  const { message, cause } = e as Error & { cause?: { message?: string } };
  console.error(`数据库迁移失败：${cause?.message ?? message}`);
  if (cause && !(e instanceof EnvError)) console.error(message);
  process.exitCode = 1;
}
