// 端到端冒烟的常量，playwright.config.ts、global-setup 和用例共用。
// E2E_SLOT=1、2…：几份 e2e 同时跑（pnpm e2e:fast、CI 分片）时各用各的端口、数据库和输出目录。不设就是 0。
export const E2E_SLOT = Number(process.env.E2E_SLOT ?? 0);
if (!Number.isInteger(E2E_SLOT) || E2E_SLOT < 0 || E2E_SLOT > 9) throw new Error("E2E_SLOT 只能是 0–9");
const suffix = E2E_SLOT ? `_${E2E_SLOT}` : "";
export const E2E_PORT = 3200 + E2E_SLOT;
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_DB = `panda_tably_e2e${suffix}`;
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? `postgres://panda:panda@localhost:5433/${E2E_DB}`;
/** 登录态（会话 cookie）存放处：在被 gitignore 的输出目录里，global-teardown 会删掉。 */
export const RESULTS_DIR = `e2e-results${suffix && `/slot${suffix}`}`;
export const AUTH_DIR = `${RESULTS_DIR}/.auth`;

export const ACCOUNTS = {
  "manager-en": { email: "e2e.manager.en@panda.test", locale: "en" },
  "manager-zh": { email: "e2e.manager.zh@panda.test", locale: "zh" },
  admin: { email: "e2e.admin@panda.test", locale: "en" },
  // 忙时门店的账号（scripts/demo-data.mts 建的，密码同样是这次随机生成的 E2E_PASSWORD）。
  "busy-en": { email: "demo.manager.en@panda.test", locale: "en" },
  "busy-zh": { email: "demo.manager@panda.test", locale: "zh" },
  "admin-zh": { email: "demo.admin@panda.test", locale: "zh" },
} as const;
export type AccountKey = keyof typeof ACCOUNTS;
export const authFile = (key: AccountKey) => `${AUTH_DIR}/${key}.json`;
