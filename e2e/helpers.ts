import { devices, expect, type Browser, type Page } from "@playwright/test";
import { query } from "./db";
import { BASE_URL } from "./env";
import { localeTag, msg, type Locale } from "./i18n";

export const busyBranchId = () => Number(process.env.E2E_BUSY_BRANCH_ID);
export const raceBranchId = () => Number(process.env.E2E_RACE_BRANCH_ID);
export const randomPhone = () => `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
export const localized = (locale: Locale, en: string, zh: string) => (locale === "en" ? en : zh);

/** 一台食客手机：独立的浏览器上下文（不带员工登录态）。 */
export async function guestPhone(browser: Browser, locale: Locale = "en") {
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL, locale: localeTag[locale], reducedMotion: "reduce" });
  await context.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE_URL }]);
  return { context, page: await context.newPage() };
}

export const timeButtons = (page: Page, locale: Locale = "en") => page.getByRole("group", { name: msg(locale, "Booking.time"), exact: true }).getByRole("button");

export const tableCard = (staff: Page, code: string, state: "free" | "dining" | "cleaning", locale: Locale = "en") =>
  staff.getByRole("article", { name: `${code}, ${msg(locale, `TableStatus.${state}`)}` });

/** `on` 打开后：匹配地址上的写请求（接口和 server action 都是 POST）照常送到服务器，回应扔掉（弱网下「办成了但没收到回信」）。 */
export async function loseReplies(page: Page, pattern: string) {
  const net = { on: false };
  await page.route(pattern, async (route) => {
    if (!net.on || route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("failed");
  });
  return net;
}

/** 看板上给空桌开台。 */
export async function openTable(staff: Page, branchId: number, code: string) {
  await staff.goto(`/branch/${branchId}`);
  await tableCard(staff, code, "free").getByRole("button", { name: msg("en", "FloorBoard.open"), exact: true }).click();
  await staff.getByRole("dialog").getByRole("button", { name: msg("en", "FloorBoard.openAction"), exact: true }).click();
  await expect(tableCard(staff, code, "dining")).toBeVisible();
  // 桌卡是先变色、服务器后确认：等真的开了台再返回，否则客人页可能抢先打开，看到「还不能点菜」。
  await expect
    .poll(async () => (await query("select 1 from table_sessions s join dining_tables d on d.id = s.table_id where d.branch_id = $1 and d.code = $2 and s.status = 'open'", [branchId, code])).length)
    .toBe(1);
}

/** 关台（没付款、没出菜都强制关）再清台，把桌还原成空桌。已经是空桌就什么也不做。 */
export async function resetTable(staff: Page, branchId: number, code: string) {
  await staff.goto(`/branch/${branchId}`);
  const card = staff.getByRole("article", { name: new RegExp(`^${code}, `) });
  await expect(card).toBeVisible();
  const clear = tableCard(staff, code, "cleaning").getByRole("button", { name: msg("en", "FloorBoard.clear"), exact: true });
  if (await tableCard(staff, code, "dining").isVisible()) {
    await staff.getByRole("button", { name: msg("en", "FloorBoard.details", { code }), exact: true }).click();
    const sheet = staff.getByRole("dialog");
    await sheet.getByRole("button", { name: msg("en", "FloorBoard.close"), exact: true }).click();
    const confirm = sheet.getByRole("button", { name: new RegExp(`^(${msg("en", "FloorBoard.closeAction")}|${msg("en", "FloorBoard.closeUnpaidAction")}|${msg("en", "FloorBoard.unservedConfirm")})$`) });
    // 有未付款 / 未出菜时要再确认一次。点下去弹层先乐观地关掉、桌卡先变色，服务端要确认时又弹回来，
    // 所以要等到「已清台」能点（请求回来了）才算关成。
    await expect(async () => {
      if ((await confirm.first().isVisible()) && (await confirm.first().isEnabled())) await confirm.first().click({ timeout: 2_000 });
      await expect(sheet).toBeHidden({ timeout: 2_000 });
      await expect(clear).toBeEnabled({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  }
  if (await tableCard(staff, code, "cleaning").isVisible()) await clear.click();
  await expect(tableCard(staff, code, "free")).toBeVisible();
}
