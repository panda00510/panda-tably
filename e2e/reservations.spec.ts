import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { authFile, E2E_DATABASE_URL } from "./env";
import { localeTag, msg } from "./i18n";

// 订座管理（M7.5）：时间轴点空档订座、候位登记 → 入座。做完都撤销，桌态还原给后面的用例。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const phone = () => `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

for (const locale of ["en", "zh"] as const) {
  test.describe(`${locale}`, () => {
    test.use({ storageState: authFile(`manager-${locale}`), locale: localeTag[locale], viewport: { width: 1180, height: 820 }, hasTouch: true });
    const t = (key: string, vars?: Record<string, string | number>) => msg(locale, key, vars);

    test(`时间轴点空档订座，再从面板取消（${locale}）`, async ({ page }) => {
      const name = `E2E gap ${locale} ${Date.now() % 100000}`;
      await page.goto(`/branch/${branchId()}/reservations`);
      await page.getByRole("button", { name: t("Reservations.views.timeline"), exact: true }).tap();

      // 第一张桌当天最后一个空档（离现在远，不和别的用例的订座抢）。
      const row = page.locator("[data-table]").first();
      const code = (await row.getAttribute("data-table"))!;
      await row.locator("[data-gap]").last().tap();
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByText(t("Reservations.new.atTable", { code }), { exact: true })).toBeVisible();
      await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
      await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill(phone());
      await sheet.locator('button[type="submit"]:not([disabled])').tap();

      // 订在点的那张桌上
      const block = row.locator("[data-booking]").filter({ hasText: name });
      await expect(block).toBeVisible();
      await block.tap();
      await sheet.getByRole("button", { name: t("Reservations.more"), exact: true }).tap();
      await page.getByRole("menuitem", { name: t("Reservations.cancel"), exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: t("Reservations.cancelAction"), exact: true }).tap();
      await expect(block).toHaveCount(0);

      // 视图选择记在本机；键盘也能走到格子
      await page.reload();
      await expect(page.getByRole("button", { name: t("Reservations.views.timeline"), exact: true })).toHaveAttribute("aria-pressed", "true");
      const stop = page.locator('[data-row][tabindex="0"]');
      await expect(stop).toHaveCount(1);
      await stop.focus();
      await page.keyboard.press("ArrowDown");
      await expect(page.locator('[data-row="1"]:focus')).toHaveCount(1);
    });

    test(`登记候位 → 安排入座（${locale}）`, async ({ page }) => {
      const name = `E2E wait ${locale} ${Date.now() % 100000}`;
      await page.goto(`/branch/${branchId()}/reservations`);
      await page.getByRole("button", { name: t("Reservations.views.waitlist") }).tap();
      await page.getByRole("button", { name: t("Waitlist.add"), exact: true }).tap();
      const sheet = page.getByRole("dialog");
      await sheet.getByLabel(t("Waitlist.name"), { exact: true }).fill(name);
      await sheet.getByRole("button", { name: t("Waitlist.submit"), exact: true }).tap();

      const entry = page.getByRole("listitem").filter({ hasText: name });
      const seat = entry.getByRole("button", { name: new RegExp(`^${t("Waitlist.seatAt", { code: "" }).trim()}`) });
      const code = (await seat.textContent())!.trim().split(" ").at(-1)!;
      await seat.tap();
      await expect(page.getByText(t("Waitlist.toasts.seated", { name, code }))).toBeVisible();
      await expect(entry.getByRole("button")).toHaveCount(0);

      // 桌态看板上这桌用餐中；关台、清台还原。
      await page.goto(`/branch/${branchId()}`);
      const card = (state: "free" | "dining" | "cleaning") => page.getByRole("article", { name: `${code}, ${t(`TableStatus.${state}`)}` });
      await expect(card("dining")).toBeVisible();
      await page.getByRole("button", { name: t("FloorBoard.details", { code }), exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: t("FloorBoard.close"), exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: t("FloorBoard.closeAction"), exact: true }).tap();
      await card("cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).tap();
      await expect(card("free")).toBeVisible();
    });
  });
}

test.describe("权限", () => {
  test.use({ storageState: authFile("manager-en") });

  test("别家门店的订座管理打不开", async ({ page }) => {
    const db = new Client({ connectionString: E2E_DATABASE_URL });
    await db.connect();
    const { rows } = await db.query<{ id: number }>("select id from branches where id <> $1 limit 1", [branchId()]);
    await db.end();
    const response = await page.goto(`/branch/${rows[0]!.id}/reservations`);
    expect(response?.status()).toBe(403);
  });
});
