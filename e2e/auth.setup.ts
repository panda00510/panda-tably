import { expect, test as setup } from "@playwright/test";
import { ACCOUNTS, authFile, type AccountKey } from "./env";
import { msg } from "./i18n";

// 从真实登录页登录每个 e2e 账号，把会话 cookie 存成 storageState，后面的用例直接带着它。
// 密码由 global-setup 现场随机生成，只在环境变量里，不写文件、不打印。
for (const key of Object.keys(ACCOUNTS) as AccountKey[]) {
  setup(`login ${key}`, async ({ page }) => {
    const password = process.env.E2E_PASSWORD;
    if (!password) throw new Error("E2E_PASSWORD 未设置（global-setup 没跑？）");

    await page.goto("/login");
    await page.getByLabel(msg("en", "Auth.email"), { exact: true }).fill(ACCOUNTS[key].email);
    await page.getByLabel(msg("en", "Auth.password"), { exact: true }).fill(password);
    await page.getByRole("button", { name: msg("en", "Auth.submit"), exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.context().storageState({ path: authFile(key) });
  });
}
