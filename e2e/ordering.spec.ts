import { devices, expect, test, type Page } from "@playwright/test";
import { qrTokenOf } from "./db";
import { authFile, BASE_URL } from "./env";
import { localeTag, msg } from "./i18n";

// 扫码点单和桌边请求（M7.4）：一下加菜、备注到厨房、叫服务员 → 看板处理 → 客人看到、叫结账 → 收款 → 结束页。
// 顺带量食客页的验收指标：360 / 375 / 412 宽不横向滚动、点按目标 ≥ 44px。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const NOTE = "less ice 少冰 🧊 <b>x</b>";

for (const locale of ["en", "zh"] as const) {
  test.describe(`${locale}`, () => {
    test.use({ storageState: authFile(`manager-${locale}`), locale: localeTag[locale] });

    test(`扫码点单、叫服务员、叫结账（${locale}）`, async ({ page: staff, browser }) => {
      const t = (key: string, vars?: Record<string, string | number>) => msg(locale, key, vars);
      const dish = (en: string, zh: string) => (locale === "en" ? en : zh);
      const barley = dish("Barley Water", "薏米水");

      // 开一张空桌
      await staff.goto(`/branch/${branchId()}`);
      const free = staff.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).first();
      const code = (await free.getAttribute("aria-label"))!.split(",")[0]!;
      await free.getByRole("button", { name: t("FloorBoard.open"), exact: true }).click();
      await staff.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).click();
      const card = (state: "free" | "dining" | "cleaning") => staff.getByRole("article", { name: `${code}, ${t(`TableStatus.${state}`)}` });
      await expect(card("dining")).toBeVisible();

      const context = await browser.newContext({ ...devices["Pixel 7"], viewport: { width: 375, height: 740 }, baseURL: BASE_URL, locale: localeTag[locale] });
      await context.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE_URL }]);
      const guest = await context.newPage();
      const sheet = guest.getByRole("dialog");
      try {
        await guest.goto(`/t/${await qrTokenOf(branchId(), code)}`);

        // 免选项的菜：点一下就进购物车，减号撤销。
        const add = guest.getByRole("button", { name: t("Guest.add", { name: barley }), exact: true });
        await add.click();
        await expect(guest.getByRole("button", { name: t("Guest.viewCart") })).toBeVisible();
        await guest.getByRole("button", { name: t("Guest.fewer", { name: barley }), exact: true }).click();
        await expect(guest.getByRole("button", { name: t("Guest.viewCart") })).toBeHidden();
        await add.click();

        for (const width of [360, 375, 412]) {
          await guest.setViewportSize({ width, height: 740 });
          await expectComfortable(guest, `menu ${width}`);
        }
        await guest.setViewportSize({ width: 375, height: 740 });

        // 带备注的菜走详情弹层；弹层里的目标同样够大。
        await guest.getByRole("button", { name: t("Guest.details", { name: barley }), exact: true }).click();
        await sheet.getByLabel(t("Guest.noteLabel")).fill(NOTE);
        await expectComfortable(guest, "dish sheet");
        await sheet.getByRole("button", { name: t("Guest.addToCart") }).click();
        await guest.getByRole("button", { name: t("Guest.details", { name: barley }), exact: true }).click();
        await sheet.getByLabel(t("Guest.noteLabel")).fill("no straw");
        await sheet.getByRole("button", { name: t("Guest.addToCart") }).click();
        await guest.getByRole("button", { name: t("Guest.viewCart") }).click();
        await expect(sheet.getByText(t("Guest.noteLine", { note: NOTE }), { exact: true })).toBeVisible(); // 和不带备注的那份分开两行
        await expect(sheet.getByTestId("guest-total")).toHaveText("$8.99"); // ($7.50 + 10% 服务费) + 9% GST = $8.99
        await expectComfortable(guest, "cart");
        await sheet.getByRole("button", { name: t("Guest.send") }).click();
        await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
        await sheet.getByRole("button", { name: t("Guest.close"), exact: true }).click();

        // 备注到了厨房
        await staff.goto(`/branch/${branchId()}/kitchen`);
        const ticket = staff.getByRole("article").filter({ has: staff.getByRole("heading", { name: code, exact: true }) });
        await expect(ticket).toContainText(NOTE);
        // 同一个位置连点两下只出一道（下面的菜刚好移上来）；紧接着点另一道照样算数
        // 带备注的行读屏名字里还有备注（serveLineWith），所以按「开头 + 结尾」匹配，三行都算。
        const [head, tail] = t("Kitchen.serveLineWith", { name: barley, quantity: 1, details: "\n" }).split("\n");
        const serve = ticket.getByRole("button", { name: new RegExp(`^${head!.trimEnd()}.*${tail}$`) });
        const undo = ticket.getByRole("button", { name: t("Kitchen.undoLine", { name: barley }), exact: true });
        await expect(serve).toHaveCount(3);
        const box = (await serve.first().boundingBox())!;
        await staff.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await staff.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(undo).toHaveCount(1);
        await undo.click();
        await expect(serve).toHaveCount(3);
        await serve.first().click();
        await serve.last().click(); // 不等上一下回来
        await expect(undo).toHaveCount(2);
        await expect(serve).toHaveCount(1);
        await undo.first().click();
        await expect(undo).toHaveCount(1);
        await undo.click();
        await expect(serve).toHaveCount(3);

        // 叫加水 → 看板 → 一下处理掉 → 客人看到
        await staff.goto(`/branch/${branchId()}`);
        const water = t("Guest.service.kind.water");
        await guest.getByRole("button", { name: t("Guest.service.open"), exact: true }).click();
        await expectComfortable(guest, "service sheet");
        await sheet.getByRole("button", { name: t("Guest.service.callLabel", { what: water }), exact: true }).click();
        await expect(sheet.getByText(t("Guest.service.onTheWay"), { exact: true })).toBeVisible();
        const done = staff.getByRole("button", { name: t("FloorBoard.doneLabel", { code }), exact: true }).first();
        await expect(done).toBeVisible();
        await done.click();
        await expect(staff.getByRole("button", { name: t("FloorBoard.doneLabel", { code }), exact: true })).toHaveCount(0);
        await expect(sheet.getByText(t("Guest.service.done"), { exact: true })).toBeVisible();
        await sheet.getByRole("button", { name: t("Guest.close"), exact: true }).click();

        // 叫结账（菜还没上也可以）→ 看板提示没上几道 → 结账 → 客人看到结束页和实收
        await guest.getByRole("button", { name: t("Guest.viewOrdered") }).click();
        await sheet.getByRole("button", { name: t("Guest.askBill") }).click();
        await expect(sheet.getByText(t("Guest.billAsked"), { exact: true })).toBeVisible();
        await expect(card("dining")).toContainText(t("FloorBoard.attention.billUnserved", { count: 3 }));
        await card("dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
        const bill = staff.getByRole("dialog");
        await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
        await bill.getByRole("button", { name: t("Billing.markPaid", { amount: "$8.99" }) }).click();
        await bill.getByRole("button", { name: t("Billing.payAnyway", { amount: "$8.99" }) }).click(); // 还有菜没上，要再确认一次
        await expect(card("cleaning")).toBeVisible();

        const thanks = guest.getByRole("heading", { name: t("Guest.ended.title") });
        await expect(thanks).toBeVisible();
        await expect(guest.getByText("$8.99", { exact: true }).first()).toBeVisible();
        await expect(guest.getByRole("button", { name: t("Guest.viewCart") })).toHaveCount(0);
        await guest.reload();
        await expect(thanks).toBeVisible();
        await expectComfortable(guest, "ended");

        await card("cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).click();
        await expect(card("free")).toBeVisible();
      } finally {
        await context.close();
      }
    });
  });
}

/** 不横向滚动；看得见的按钮、链接、输入框（弹层开着时只看弹层）宽高都 ≥ 44px。 */
async function expectComfortable(page: Page, where: string) {
  await page.waitForTimeout(350); // 弹层滑入动画
  const problems = await page.evaluate(() => {
    const root = document.querySelector('[role="dialog"]') ?? document.body;
    const small = [...root.querySelectorAll<HTMLElement>("button, a[href], input, textarea, label:has(input)")]
      .filter((el) => el.checkVisibility() && !el.closest("nextjs-portal, [data-sonner-toaster], .sr-only") && !el.matches(".sr-only"))
      .filter((el) => !(el instanceof HTMLInputElement && (el.type === "radio" || el.type === "checkbox")))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.width < 43.5 || r.height < 43.5))
      .map(({ el, r }) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(r.width)}x${Math.round(r.height)}`);
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    return overflow > 0 ? [...small, `overflow ${overflow}px`] : small;
  });
  expect(problems, where).toEqual([]);
}
