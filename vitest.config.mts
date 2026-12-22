import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) process.loadEnvFile();

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

export default defineConfig({
  resolve: {
    alias: { "@/": new URL("./src/", import.meta.url).pathname },
  },
  test: {
    environment: "node",
    // 只防测试卡死，不是性能指标：密码哈希故意很慢，GitHub 的小机器上一个用例算十几次就会超过默认的 5 秒。
    testTimeout: 20_000,
    include: ["src/**/*.test.ts"],
    // 测试永远连测试库，绝不碰开发库。
    env: testDatabaseUrl ? { DATABASE_URL: testDatabaseUrl } : {},
    globalSetup: ["./src/lib/db/test-global-setup.ts"],
    // 事务里另取连接的自动检测（见文件头），永远开着。
    setupFiles: ["./src/lib/db/test-tx-guard.ts"],
    // next-intl 的 ESM 产物写的是 "next/navigation"（无扩展名），交给 Node 原生加载会解析失败；让 Vitest 转译它。
    server: { deps: { inline: ["next-intl"] } },
  },
});
