// 端到端冒烟的常量，playwright.config.ts、global-setup 和用例共用。
export const E2E_PORT = 3200;
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_DB = "panda_tably_e2e";
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? `postgres://panda:panda@localhost:5433/${E2E_DB}`;
/** 登录态（会话 cookie）存放处：在被 gitignore 的输出目录里，global-teardown 会删掉。 */
export const AUTH_DIR = "e2e-results/.auth";

export const ACCOUNTS = {
  "manager-en": { email: "e2e.manager.en@panda.test", locale: "en" },
  "manager-zh": { email: "e2e.manager.zh@panda.test", locale: "zh" },
  admin: { email: "e2e.admin@panda.test", locale: "en" },
} as const;
export type AccountKey = keyof typeof ACCOUNTS;
export const authFile = (key: AccountKey) => `${AUTH_DIR}/${key}.json`;
