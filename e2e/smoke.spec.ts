import { devices, expect, test, type Locator, type Page } from "@playwright/test";
import { qrTokenOf } from "./db";
import { ACCOUNTS, authFile, BASE_URL } from "./env";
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
        // 1. 食客订座（免注册，两步）。挑第 3 个时间格（避开「点确认时已经过去」）。
        // 验收指标：从门店页到确认页 ≤ 4 次点击 + 姓名、手机号两个输入，脚本操作 ≤ 30 秒。
        await guest.goto("/book/chinatown");
        const started = Date.now();
        let taps = 0;
        const tap = async (target: Locator) => {
          taps++;
          await target.click();
        };
        await tap(timeButtons(guest, locale).nth(2));
        await guest.getByLabel(t("Booking.name"), { exact: true }).fill(guestName);
        // 手机返回键回到选时间，不离开页面；再选一次，填过的姓名还在。
        await guest.goBack();
        await tap(timeButtons(guest, locale).nth(2));
        await expect(guest.getByLabel(t("Booking.name"), { exact: true })).toHaveValue(guestName);
        await guest.getByLabel(t("Booking.phone"), { exact: true }).fill(phone);
        await expect(guest.getByText(t("Booking.privacy"), { exact: true })).toBeVisible(); // PDPA 告知行（M6.3）
        await tap(guest.getByRole("button", { name: t("Booking.confirm"), exact: true }));
        await expect(guest).toHaveURL(/\/book\/r\/[A-Za-z0-9]+$/);
        await expect(guest.getByRole("heading", { name: t("Booking.success.title.confirmed") })).toBeVisible();
        await expect(guest.getByText(t("Booking.success.forName", { name: guestName }))).toBeVisible();
        expect(taps).toBeLessThanOrEqual(4);
        expect(Date.now() - started).toBeLessThan(30_000);

        // 首页记得这台设备订过：「你的订座」回到同一个确认页。没配 WhatsApp，页面不说会发消息（D29）。
        const confirmation = guest.url();
        await expect(guest.getByText(t("Booking.success.save"), { exact: true })).toBeVisible();
        await guest.goto("/");
        const mine = guest.getByRole("region", { name: t("Booking.mine.title") }).getByRole("link");
        await expect(mine).toContainText(localized(locale, "Chinatown", "牛车水"));
        await mine.click();
        await expect(guest).toHaveURL(confirmation);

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
        // 逐道出菜（D32）：先出薏米水，食客看到「已上 1/2」；撤销后回到制作中；最后整单已出。
        const barley = localized(locale, "Barley Water", "薏米水");
        const serveBarley = ticket.getByRole("button", { name: t("Kitchen.serveLine", { name: barley, quantity: 2 }), exact: true });
        const undoBarley = ticket.getByRole("button", { name: t("Kitchen.undoLine", { name: barley }), exact: true });
        await serveBarley.click(); // 页面刚打开就点一下必须生效（曾经被「点一下页面启用提示音」那行提示的消失吞掉）
        await expect(undoBarley).toBeVisible();
        await guest.getByRole("tab", { name: t("Guest.orderedTab") }).click();
        await expect(guest.getByText(t("Guest.status.partial", { done: 1, total: 2 }), { exact: true })).toBeVisible(); // 食客页 4 秒轮询一次，expect 自动等
        await expect(guest.getByText(t("Guest.lineServed"), { exact: true })).toHaveCount(1);
        await undoBarley.click();
        await expect(serveBarley).toBeEnabled();
        await expect(guest.getByText(t("Guest.lineServed"), { exact: true })).toHaveCount(0);
        await serveBarley.click();
        const markServed = ticket.getByRole("button", { name: t("Kitchen.markServed") });
        await markServed.click();
        await expect(markServed).toBeHidden(); // 票移到「最近已出」
        await expect(guest.getByText(t("Guest.status.served"), { exact: true })).toBeVisible();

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

        // 8. 散客开台最多点两下：卡片上的「开台」→ 面板里确认（人数已经给了默认值）。做完关台、清台，还原桌态。
        await staff.goto(`/branch/${branchId()}`);
        const tableCard = (state: "free" | "dining" | "cleaning") => staff.getByRole("article", { name: `${tableCode}, ${t(`TableStatus.${state}`)}` });
        let staffTaps = 0;
        const staffTap = async (target: Locator) => {
          staffTaps++;
          await target.click();
        };
        await staffTap(tableCard("free").getByRole("button", { name: t("FloorBoard.open"), exact: true }));
        await staffTap(staff.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }));
        await expect(tableCard("dining")).toBeVisible();
        expect(staffTaps).toBeLessThanOrEqual(2);
        await staff.getByRole("button", { name: t("FloorBoard.details", { code: tableCode }), exact: true }).click();
        await staff.getByRole("dialog").getByRole("button", { name: t("FloorBoard.close"), exact: true }).click();
        await staff.getByRole("dialog").getByRole("button", { name: t("FloorBoard.closeAction"), exact: true }).click();
        await tableCard("cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).click();
        await expect(tableCard("free")).toBeVisible();
      } finally {
        await guestContext.close();
      }
    });
  });
}

// 客人自己改时间、再取消（D28），顺带看日历文件。
for (const locale of ["en", "zh"] as const) {
  test(`客人自助改时间和取消（${locale}）`, async ({ browser }) => {
    const t = (key: string, vars?: Record<string, string | number>) => msg(locale, key, vars);
    const context = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL, locale: localeTag[locale] });
    await context.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE_URL }]);
    const guest = await context.newPage();
    try {
      await guest.goto("/book/chinatown");
      await timeButtons(guest, locale).nth(3).click();
      await guest.getByLabel(t("Booking.name"), { exact: true }).fill(`E2E self ${locale}`);
      await guest.getByLabel(t("Booking.phone"), { exact: true }).fill(`9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`);
      await guest.getByRole("button", { name: t("Booking.confirm"), exact: true }).click();
      await expect(guest).toHaveURL(/\/book\/r\/[a-f0-9]+$/);
      const code = guest.url().split("/").pop()!;
      const calendar = () => guest.request.get(`/api/book/r/${code}/calendar?lang=${locale}`);

      const before = await calendar();
      expect(before.headers()["content-type"]).toContain("text/calendar");
      const startLine = /DTSTART:\d{8}T\d{6}Z/;
      const oldStart = startLine.exec(await before.text())![0];

      await guest.getByRole("button", { name: t("Booking.manage.change"), exact: true }).click();
      await timeButtons(guest, locale).nth(8).click();
      await guest.getByRole("button", { name: new RegExp(`^${t("Booking.manage.changeTo", { when: "" }).trim()}`) }).click();
      await expect(guest.getByRole("status").filter({ hasText: t("Booking.manage.changedSave") })).toBeVisible();
      expect(startLine.exec(await (await calendar()).text())![0]).not.toBe(oldStart);

      await guest.getByRole("button", { name: t("Booking.manage.cancel"), exact: true }).click();
      await guest.getByRole("button", { name: t("Booking.manage.cancelConfirm"), exact: true }).click();
      await expect(guest.getByRole("heading", { name: t("Booking.success.title.cancelled") })).toBeVisible();
      expect((await calendar()).status()).toBe(404);
      // 结束了的订座从首页消失
      await guest.goto("/");
      await expect(guest.getByRole("link", { name: t("Home.staffPortal") })).toBeVisible();
      await expect(guest.getByRole("region", { name: t("Booking.mine.title") })).toBeHidden();
    } finally {
      await context.close();
    }
  });
}

const timeButtons = (page: Page, locale: Locale) => page.getByRole("group", { name: msg(locale, "Booking.time"), exact: true }).getByRole("button");

const localized = (locale: Locale, en: string, zh: string) => (locale === "en" ? en : zh);

async function expectBillRow(bill: ReturnType<Page["getByRole"]>, label: string, amount: string) {
  await expect(bill.getByText(label, { exact: true })).toBeVisible();
  await expect(bill.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]")).toHaveText(amount);
}

// 换语种时根布局整个重建，暗色不能丢。
test("暗色下切换语言仍是暗色", async ({ page }) => {
  const html = page.locator("html");
  await page.goto("/login");
  await page.getByRole("button", { name: msg("en", "ThemeToggle.switchToDark"), exact: true }).click();
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("combobox", { name: msg("en", "LocaleSwitcher.label"), exact: true }).selectOption("zh");
  await expect(html).toHaveAttribute("lang", "zh");
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("combobox", { name: msg("zh", "LocaleSwitcher.label"), exact: true }).selectOption("en");
  await expect(html).toHaveAttribute("lang", "en");
  await expect(html).toHaveClass(/\bdark\b/);
});

// 登录后的 next 只认站内地址。/..//evil.test 开头像站内路径，解析完是另一个域名。
test("登录链接里的 next 不能把人带到站外", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  // 站外地址由用例自己应答，不发任何真实请求。
  await page.route("http://evil.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>outside</h1>" }));
  await page.goto(`/login?next=${encodeURIComponent("/..//evil.test/hq")}`);
  await page.getByLabel(msg("en", "Auth.email"), { exact: true }).fill(ACCOUNTS.admin.email);
  await page.getByLabel(msg("en", "Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: msg("en", "Auth.submit"), exact: true }).click();
  await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/hq$/);
  await context.close();
});
