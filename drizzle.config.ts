import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

// drizzle-kit 不会自己读 .env；CI 等环境直接注入变量时没有 .env 文件，所以先判断。
if (existsSync(".env")) process.loadEnvFile();

export default defineConfig({
  dialect: "postgresql",
  // 每个业务模块只在自己的 schema.ts 里声明表。
  schema: "./src/modules/*/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL! },
  strict: true,
  verbose: true,
});
