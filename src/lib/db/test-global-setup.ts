import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

// 跑测试前把测试库迁移到最新。测试库由 docker/initdb 创建，与开发库隔离。
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL 未设置：复制 .env.example 为 .env");

  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  } catch (err) {
    throw new Error(`测试库迁移失败（数据库是否已启动？执行 pnpm db:up）：${(err as Error).message}`);
  } finally {
    await pool.end();
  }
}
