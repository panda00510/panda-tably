import { randomBytes } from "node:crypto";
import { devices, expect, test } from "@playwright/test";
import { query } from "./db";
import { authFile, BASE_URL } from "./env";
import { msg } from "./i18n";

// 开一家新店（M7.6）：空门店 → 按开店清单做完 → 食客能订上。末尾把这家店停业，不影响别的用例。
test.use({ storageState: authFile("admin"), locale: "en-US" });

const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

test("空门店按清单做完，食客就能订座", async ({ page, browser }) => {
  const slug = `setup-${Date.now() % 1_000_000}`;
  const name = `E2E New ${slug}`;
  const step = (id: string) => page.locator(`a[data-step="${id}"]`);
  const guestContext = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL, locale: "en-US" });
  await guestContext.addCookies([{ name: "NEXT_LOCALE", value: "en", url: BASE_URL }]);
  const guest = await guestContext.newPage();

  try {
    // 1. 建门店，直接落在开店清单上。
    await page.goto("/hq/branches/new");
    await page.getByLabel(t("BranchForm.slug"), { exact: true }).fill(slug);
    await page.getByLabel(t("BranchForm.nameIn", { language: "English" }), { exact: true }).fill(name);
    await page.getByRole("button", { name: t("BranchForm.create"), exact: true }).click();
    await expect(page).toHaveURL(/\/branch\/\d+\/settings\/setup$/);
    const branchPath = new URL(page.url()).pathname.replace("/settings/setup", "");
    // 和其他测试门店同一个时区（下拉框里没有 Etc/GMT，直接改 e2e 库）：深夜跑也订得到当天。
    await query("update branches set timezone = $1 where slug = $2", [process.env.E2E_TIMEZONE, slug]);
    for (const id of ["hours", "tables", "rules", "tax", "staff", "qr"]) await expect(step(id)).toHaveAttribute("data-done", "false");

    // 还没准备好：食客看到的是「暂未开放」，不是一页空时段。
    await guest.goto(`/book/${slug}`);
    await expect(guest.getByRole("heading", { name: t("Booking.notReady.title", { branch: name }) })).toBeVisible();

    // 2. 营业时间。有改动没保存就点别处：先问，取消则留在原地。
    await step("hours").click();
    await page.getByRole("button", { name: t("HoursEditor.addPeriod"), exact: true }).first().click();
    await page.getByLabel(t("HoursEditor.opensAt", { day: "Monday" }), { exact: true }).fill("00:00");
    await page.getByLabel(t("HoursEditor.closesAt", { day: "Monday" }), { exact: true }).fill("23:59");
    await page.getByRole("button", { name: t("HoursEditor.copyToAll", { day: "Monday" }), exact: true }).click();
    let asked = "";
    page.once("dialog", (dialog) => {
      asked = dialog.message();
      void dialog.dismiss();
    });
    await page.getByRole("link", { name: t("StaffShell.bookingRules"), exact: true }).click();
    expect(asked).toBe(t("SaveBar.leave"));
    await expect(page).toHaveURL(`${BASE_URL}${branchPath}/settings/hours`);
    await page.getByRole("button", { name: t("HoursEditor.save"), exact: true }).click();
    await expect(page.getByText(t("SaveBar.saved"), { exact: true })).toBeVisible();

    // 3. 桌台。
    await page.goto(`${branchPath}/settings/tables`);
    await page.getByRole("button", { name: t("TablesEditor.newArea"), exact: true }).first().click();
    await page.getByLabel(t("TablesEditor.areaNameIn", { language: "English" }), { exact: true }).fill("Main hall");
    await page.getByRole("button", { name: t("TablesEditor.create"), exact: true }).click();
    await page.getByRole("button", { name: t("TablesEditor.addTable"), exact: true }).first().click();
    await page.getByLabel(t("TablesEditor.code"), { exact: true }).fill("A1");
    await page.getByLabel(t("TablesEditor.capacityMax"), { exact: true }).fill("4");
    await page.getByRole("button", { name: t("TablesEditor.create"), exact: true }).click();
    await expect(page.getByRole("heading", { name: t("TablesEditor.editTable", { code: "A1" }) })).toBeVisible();

    // 4. 订座规则和税费：默认值看过、确认。
    await page.goto(`${branchPath}/settings/booking-rules`);
    await page.getByRole("button", { name: t("BookingRules.confirmDefaults"), exact: true }).click();
    await expect(page.getByText(t("SaveBar.saved"), { exact: true })).toBeVisible();
    await page.goto(`${branchPath}/settings/tax`);
    await page.getByRole("button", { name: t("TaxRules.confirmDefaults"), exact: true }).click();
    await expect(page.getByText(t("SaveBar.saved"), { exact: true })).toBeVisible();

    // 5. 员工账号（密码现场随机，不打印）。
    await page.goto(`${branchPath}/settings/staff`);
    await page.getByRole("button", { name: t("StaffAdmin.newAccount"), exact: true }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(t("StaffAdmin.name"), { exact: true }).fill("E2E Floor");
    await sheet.getByLabel(t("StaffAdmin.email"), { exact: true }).fill(`${slug}@panda.test`);
    await sheet.getByLabel(t("StaffAdmin.password"), { exact: true }).fill(randomBytes(18).toString("base64url"));
    await sheet.getByRole("button", { name: t("StaffAdmin.create"), exact: true }).click();
    await expect(sheet).toBeHidden();

    // 6. 打印二维码（无头浏览器里 window.print 什么都不做）。
    await page.goto(`${branchPath}/settings/tables/qr`);
    await page.getByRole("button", { name: t("QrSheet.print"), exact: true }).click();
    await expect(async () => {
      await page.goto(`${branchPath}/settings/setup`);
      for (const id of ["hours", "tables", "menu", "rules", "tax", "staff", "qr"]) await expect(step(id)).toHaveAttribute("data-done", "true", { timeout: 2_000 });
    }).toPass();

    // 7. 食客订得上。
    await guest.goto(`/book/${slug}`);
    await guest.getByRole("group", { name: t("Booking.time"), exact: true }).getByRole("button").nth(2).click();
    await guest.getByLabel(t("Booking.name"), { exact: true }).fill("E2E Setup");
    await guest.getByLabel(t("Booking.phone"), { exact: true }).fill(`9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`);
    await guest.getByRole("button", { name: t("Booking.confirm"), exact: true }).click();
    await expect(guest.getByRole("heading", { name: t("Booking.success.title.confirmed") })).toBeVisible();

    // 收尾：停业这家店。刚订的那条还没到，先列名单，确认后才停（D40）。
    await page.goto(`/hq/branches/${branchPath.split("/").pop()}`);
    await page.getByRole("button", { name: t("BranchActive.pause"), exact: true }).click();
    await page.getByRole("button", { name: t("BranchActive.confirmPause"), exact: true }).click();
    const notice = page.getByRole("alert").filter({ hasText: t("AffectedBookings.body") });
    await expect(notice.getByText("E2E Setup", { exact: true })).toBeVisible();
    await notice.getByRole("button", { name: t("BranchActive.pauseAnyway"), exact: true }).click();
    await expect(page.getByRole("button", { name: t("BranchActive.reopen"), exact: true })).toBeVisible();
  } finally {
    await guestContext.close();
  }
});
