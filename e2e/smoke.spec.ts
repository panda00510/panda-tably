import { devices, expect, test, type Page } from "@playwright/test";
import { qrTokenOf } from "./db";
import { authFile, BASE_URL } from "./env";
import { localeTag, msg, pattern, type Locale } from "./i18n";

// 订座 → 到店入座 → 扫码点单 → 出单 → 结账 → 清台，中英各跑一遍。
// 文案取自 messages/*.json（和应用同一份），所以两种语言共用同一份用例。
const branchId = () => Number(process.env.E2E_BRANCH_ID);

// 点单：薏米水 ×2（$2.50 × 2）+ 海南鸡饭（白切、加卤蛋 $6.80 + $1.20）。
// 小计 $13.00；Service Charge 10% = $1.30；GST 9% 加在（小计 + SC）$14.30 上 = $1.287 → 四舍五入 $1.29；合计 $15.59。
const BILL = { subtotal: "$13.00", serviceCharge: "$1.30", gst: "$1.29", total: "$15.59" };

for (const locale of ["en", "zh"] as const) {
  test.describe(`${locale}`, () => {
    test.use({ storageState: authFile(`manager-${locale}`), locale: localeTag[locale] });

    test(`订座 → 入座 → 点单 → 出单 → 结账 → 清台（${locale}）`, async ({ page: staff, browser }) => {
      const t = (key: string, vars?: Record<string, string | number>) => msg(locale, key, vars);
      const guestName = `E2E ${locale} ${Date.now() % 100000}`;
      const phone = `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

      // 食客用手机（Pixel 7 尺寸），不带员工登录态；语种由 NEXT_LOCALE cookie 决定。
      const guestContext = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL, locale: localeTag[locale] });
      await guestContext.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE_URL }]);
      const guest = await guestContext.newPage();

      try {
        // 1. 食客订座（免注册）：挑一个稍后的时间格（第 3 格，避开「点确认时已经过去」），填姓名手机号。
        await guest.goto("/book/chinatown");
        // 订座分三步：人数和日期 → 选时间 → 填资料。选时间会自动进入第 3 步。
        await guest.getByRole("button", { name: `${t("Booking.steps.next")} · ${t("Booking.steps.time")}`, exact: true }).click();
        await guest.getByRole("listbox", { name: t("Booking.time"), exact: true }).getByRole("option").nth(2).click();
        await guest.getByLabel(t("Booking.name"), { exact: true }).fill(guestName);
        await guest.getByLabel(t("Booking.phone"), { exact: true }).fill(phone);
        await expect(guest.getByText(t("Booking.privacy"), { exact: true })).toBeVisible(); // PDPA 告知行（M6.3）
        await guest.getByRole("button", { name: t("Booking.confirm"), exact: true }).click();
        await expect(guest).toHaveURL(/\/book\/r\/[A-Za-z0-9]+$/);
        await expect(guest.getByRole("heading", { name: t("Booking.success.title.confirmed") })).toBeVisible();
        await expect(guest.getByText(t("Booking.success.forName", { name: guestName }))).toBeVisible();

        // 2. 员工在订座列表里看到这条预订，客人到店 → 入座。
        await staff.goto(`/branch/${branchId()}/reservations`);
        const row = staff.getByRole("listitem").filter({ hasText: guestName });
        await expect(row.getByText(t("Reservations.status.confirmed"), { exact: true })).toBeVisible();
        const tableText = await row.getByText(pattern(locale, "Reservations.tableCode", ["code"])).textContent();
        const tableCode = pattern(locale, "Reservations.tableCode", ["code"]).exec(tableText!.trim())!.groups!.code!;
        await row.getByRole("button", { name: t("Reservations.seat"), exact: true }).click();
        await expect(staff.getByText(t("Reservations.toasts.seated", { name: guestName }))).toBeVisible();
        await expect(row.getByText(t("Reservations.status.seated"), { exact: true })).toBeVisible();

        // 3. 桌态看板：这桌「用餐中」。
        await staff.goto(`/branch/${branchId()}`);
        const card = staff.getByRole("article", { name: `${tableCode}, ${t("TableStatus.dining")}` });
        await expect(card).toBeVisible();

        // 4. 食客扫桌贴二维码（/t/<token>）→ 点单：薏米水 ×2、海南鸡饭（白切 + 卤蛋）→ 发送到厨房。
        const token = await qrTokenOf(branchId(), tableCode);
        await guest.goto(`/t/${token}`);
        await guest.getByRole("button", { name: t("Guest.add", { name: localized(locale, "Barley Water", "薏米水") }), exact: true }).click();
        await guest.getByRole("button", { name: t("Guest.more", { name: localized(locale, "Barley Water", "薏米水") }), exact: true }).click();
        await guest.getByRole("button", { name: t("Guest.add", { name: localized(locale, "Hainanese Chicken Rice", "海南鸡饭") }), exact: true }).click();
        const sheet = guest.getByRole("dialog");
        await sheet.getByText(localized(locale, "Steamed", "白切"), { exact: true }).click();
        await sheet.getByText(localized(locale, "Braised egg", "卤蛋"), { exact: true }).click();
        await sheet.getByRole("button", { name: t("Guest.addToCart") }).click();
        await guest.getByRole("button", { name: t("Guest.viewCart") }).click();
        await guest.getByRole("button", { name: t("Guest.send") }).click();
        await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();

        // 5. 厨房出单列表出现这张票 → 标记已出；食客那边「已点」里状态变成已上菜。
        await staff.goto(`/branch/${branchId()}/kitchen`);
        const ticket = staff.getByRole("article").filter({ has: staff.getByRole("heading", { name: tableCode, exact: true }) });
        await expect(ticket).toContainText(localized(locale, "Barley Water", "薏米水"));
        await expect(ticket).toContainText(localized(locale, "Hainanese Chicken Rice", "海南鸡饭"));
        const markServed = ticket.getByRole("button", { name: t("Kitchen.markServed") });
        await markServed.click(); // 页面刚打开就点一下必须生效（曾经被「点一下页面启用提示音」那行提示的消失吞掉）
        await expect(markServed).toBeHidden(); // 票移到「最近已出」
        await guest.getByRole("tab", { name: t("Guest.orderedTab") }).click();
        await expect(guest.getByText(t("Guest.status.served"), { exact: true })).toBeVisible(); // 食客页 4 秒轮询一次，expect 自动等

        // 6. 结账：账单明细 + 小计 / Service Charge 10% / GST 9%（级联）/ 合计，现金付款 → 桌变「待清台」。
        await staff.goto(`/branch/${branchId()}`);
        await staff.getByRole("article", { name: `${tableCode}, ${t("TableStatus.dining")}` }).getByRole("button", { name: t("FloorBoard.bill") }).click();
        const bill = staff.getByRole("dialog");
        await expectBillRow(bill, t("Billing.subtotal"), BILL.subtotal);
        await expectBillRow(bill, "Service Charge (10%)", BILL.serviceCharge);
        await expectBillRow(bill, "GST (9%)", BILL.gst);
        await expect(bill.getByTestId("bill-total")).toHaveText(BILL.total);
        await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
        await bill.getByRole("button", { name: t("Billing.markPaid", { amount: BILL.total }) }).click();
        await expect(staff.getByText(t("Billing.paidToast", { code: tableCode, amount: BILL.total }))).toBeVisible();
        await expect(staff.getByRole("article", { name: `${tableCode}, ${t("TableStatus.cleaning")}` })).toBeVisible();

        // 7. 清台 → 桌回到「空桌」；食客的点单页提示桌已关；订座列表里这条是「已完成」。
        await staff.getByRole("article", { name: `${tableCode}, ${t("TableStatus.cleaning")}` }).getByRole("button", { name: t("FloorBoard.clear") }).click();
        await expect(staff.getByRole("article", { name: `${tableCode}, ${t("TableStatus.free")}` })).toBeVisible();
        await guest.reload();
        await expect(guest.getByRole("button", { name: t("Guest.viewCart") })).toBeHidden();
        await staff.goto(`/branch/${branchId()}/reservations`);
        await expect(staff.getByRole("listitem").filter({ hasText: guestName }).getByText(t("Reservations.status.completed"), { exact: true })).toBeVisible();
      } finally {
        await guestContext.close();
      }
    });
  });
}

const localized = (locale: Locale, en: string, zh: string) => (locale === "en" ? en : zh);

async function expectBillRow(bill: ReturnType<Page["getByRole"]>, label: string, amount: string) {
  await expect(bill.getByText(label, { exact: true })).toBeVisible();
  await expect(bill.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]")).toHaveText(amount);
}
