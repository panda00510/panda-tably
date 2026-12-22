import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, E2E_DATABASE_URL, E2E_PORT, E2E_SLOT, RESULTS_DIR } from "./e2e/env";

// 端到端冒烟：用 pnpm e2e 跑。流程和注意事项见 ARCHITECTURE「端到端冒烟」一节。
// 数据库：专用库 panda_tably_e2e（global-setup 每次删掉重建，永远不碰开发库 / 测试库）。
// 应用：webServer 里 pnpm build 一次，再用 next start 起生产构建（端口 3200），环境变量指向 e2e 库。

export default defineConfig({
  testDir: "./e2e",
  outputDir: RESULTS_DIR,
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  // 所有用例共用同一家门店的同一批桌台，串行跑。
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: `playwright-report${E2E_SLOT ? `/slot_${E2E_SLOT}` : ""}` }]],
  use: { baseURL: BASE_URL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    {
      name: "setup",
      testMatch: /auth\.setup\.ts/,
      // 项目级 webServer 在 globalSetup 之后启动，所以起来时 e2e 库已经建好。
      webServer: {
        // E2E_SKIP_BUILD=1：沿用上一次的 .next 构建，只改了用例时省掉两分钟。
        command: `${process.env.E2E_SKIP_BUILD ? "" : "pnpm build && "}pnpm exec next start -p ${E2E_PORT}`,
        url: `${BASE_URL}/api/health`,
        timeout: 600_000,
        reuseExistingServer: false,
        gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
        stdout: "pipe",
        env: { DATABASE_URL: E2E_DATABASE_URL, APP_URL: BASE_URL, PORT: String(E2E_PORT) },
      },
    },
    {
      name: "chromium",
      testIgnore: [/auth\.setup\.ts/, /devices\.spec\.ts/],
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    // 真机引擎和尺寸：只跑 devices.spec.ts（食客手机 @phone、门店平板 @tablet），经 e2e/https.ts 走 https。
    ...(
      [
        ["iphone", "iPhone 15", /@phone/],
        ["android", "Pixel 7", /@phone/],
        ["ipad", "iPad Mini landscape", /@tablet/],
      ] as const
    ).map(([name, device, grep]) => ({
      name,
      grep,
      testMatch: /devices\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices[device], ignoreHTTPSErrors: true },
    })),
  ],
});
