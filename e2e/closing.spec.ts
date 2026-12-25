import { expect, test, type Page } from "@playwright/test";
import { query } from "./db";
import { authFile } from "./env";
import { tableCard } from "./helpers";
import { localeTag, msg } from "./i18n";

// M8.3（D37）：两桌用不同方式付款、其中一桌退一道菜 → 日结对得上 → 更正付款方式 → 打印视图 → 下载 CSV。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
const FRIED = "Yangzhou Fried Rice";

test.use({ storageState: authFile("manager-en"), locale: localeTag.en, viewport: { width: 1024, height: 768 } });

/** 开第 nth 张空桌、代点两份炒饭，返回桌号和面板。两拨客人坐不同的桌，日结里才分得清。 */
async function seated(page: Page, nth: number) {
  await page.goto(`/branch/${branchId()}`);
  const free = page.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).nth(nth);
  const code = (await free.getAttribute("aria-label"))!.split(",")[0]!;
  await tableCard(page, code, "free").getByRole("button", { name: t("FloorBoard.open"), exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).click();
  await expect(tableCard(page, code, "dining")).toBeVisible();
  await page.getByRole("button", { name: t("FloorBoard.details", { code }), exact: true }).click();
  const panel = page.getByRole("dialog").first();
  await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
  const fried = panel.getByRole("button", { name: new RegExp(`^${FRIED} `) });
  await fried.click();
  await fried.click();
  await panel.getByRole("button", { name: t("Guest.send") }).click();
  await expect(panel.getByText(t("TableOrders.byStaff"), { exact: true })).toBeVisible();
  // 操作提示不能盖住面板里的付款按钮（鼠标停在提示上它不会消失，会一直挡着）。
  const toast = await page.locator("[data-sonner-toast]").first().boundingBox();
  expect(toast!.x + toast!.width).toBeLessThan((await panel.boundingBox())!.x);
  return { code, panel };
}

async function payAndClear(page: Page, code: string, method: "cash" | "card") {
  const panel = page.getByRole("dialog").first();
  await panel.getByRole("button", { name: t("FloorBoard.back"), exact: true }).click();
  await panel.getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
  await panel.getByRole("radio", { name: t(`Billing.methods.${method}`) }).click();
  await panel.getByRole("button", { name: /^Mark paid/ }).click();
  // 菜还没出：确认后再付。
  await panel.getByRole("button", { name: /^Pay .+ and close anyway$/ }).click();
  await tableCard(page, code, "cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).click();
  await expect(tableCard(page, code, "free")).toBeVisible();
}

const cents = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);
/** 这次开的那一桌最后一张账单。 */
const lastBill = async (code: string) =>
  (await query<{ total_cents: number; payment_method: string }>("select total_cents, payment_method from bills where branch_id = $1 and table_code = $2 and status = 'paid' order by id desc limit 1", [branchId(), code]))[0]!;

test("日结对得上、能更正付款方式、能打印、能导出", async ({ page }) => {
  const first = await seated(page, 0);
  await payAndClear(page, first.code, "cash");

  const second = await seated(page, 1);
  await second.panel.getByRole("button", { name: t("TableOrders.cancelLabel", { name: FRIED }), exact: true }).click();
  const form = second.panel.getByRole("form", { name: t("TableOrders.cancelLabel", { name: FRIED }) });
  await form.getByText(t("CancelReason.sold_out"), { exact: true }).click();
  await form.getByRole("button", { name: t("TableOrders.confirm", { quantity: 1 }), exact: true }).click();
  await expect(second.panel.getByText(`1 cancelled · ${t("CancelReason.sold_out")}`)).toBeVisible();
  await payAndClear(page, second.code, "card");

  await page.goto(`/branch/${branchId()}/closing`);
  await expect(page.getByRole("status").first()).toContainText("isn't over yet");
  const paid = page.locator("section", { has: page.getByRole("heading", { name: t("Closing.bills.title"), exact: true }) });
  const row = (code: string) => paid.locator("li", { hasText: t("Closing.bills.table", { code }) }).last();
  const [cash, card] = [await lastBill(first.code), await lastBill(second.code)];
  expect([cash.payment_method, card.payment_method]).toEqual(["cash", "card"]);
  expect(cash.total_cents).toBeGreaterThan(card.total_cents); // 第二桌退了一份
  await expect(row(first.code)).toContainText(t("Billing.methods.cash"));
  await expect(row(second.code)).toContainText(t("Billing.methods.card"));

  const cancelled = page.locator("section", { has: page.getByRole("heading", { name: t("Closing.cancelled.title"), exact: true }) });
  await expect(cancelled).toContainText(FRIED);
  await expect(cancelled).toContainText(t("CancelReason.sold_out"));

  // 合计 = 账单列表逐张相加（这一天别的用例付的单也在里面）。
  const sumOfRows = async () => (await paid.locator(":scope ul > li > div span.font-semibold").allTextContents()).filter((s) => s.includes("$")).reduce((n, s) => n + cents(s), 0);
  const total = async () => cents((await page.getByTestId("closing-total").textContent())!);
  expect(await total()).toBe(await sumOfRows());
  const before = await total();

  // 清点现金
  const expectedCash = await query<{ n: number }>(
    "select coalesce(sum(total_cents), 0)::int as n from bills where branch_id = $1 and payment_method = 'cash' and paid_at > now() - interval '6 hours'",
    [branchId()],
  );
  await page.getByLabel(t("Closing.cash.counted")).fill(((expectedCash[0]!.n - 50) / 100).toFixed(2));
  await expect(page.getByText(t("Closing.cash.short", { amount: "$0.50" }))).toBeVisible();

  // ---------- 更正付款方式：现金 → 其他 ----------
  await row(first.code).getByRole("button", { name: new RegExp(`^Change method: table ${first.code},`) }).click();
  const fix = page.getByRole("form", { name: new RegExp(`^Change method: table ${first.code},`) });
  await fix.getByText(t("Billing.methods.other"), { exact: true }).click();
  await fix.getByRole("button", { name: t("Closing.bills.save"), exact: true }).click();
  await expect(row(first.code)).toContainText(t("Closing.bills.originally", { method: t("Billing.methods.cash") }));
  await expect(row(first.code)).toContainText(/Cash → Other by .+ at \d\d:\d\d/);
  expect((await lastBill(first.code)).payment_method).toBe("other");
  expect(await total()).toBe(before);

  // ---------- 打印：应用开着暗色也是白纸黑字，没有导航和按钮 ----------
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("aside")).toBeHidden();
  await expect(page.getByRole("button", { name: t("Closing.print"), exact: true })).toBeHidden();
  await expect(row(first.code).locator("button")).toHaveCount(1);
  await expect(row(first.code).locator("button")).toBeHidden();
  const ink = await page.getByTestId("closing-total").evaluate((el) => getComputedStyle(el).color);
  expect(ink).toMatch(/^(rgb\(0, 0, 0\)|(lab|oklch)\(0 0 0\))$/);
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // ---------- CSV ----------
  const href = await page.getByRole("button", { name: t("Closing.export"), exact: true }).getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/csv");
  const csv = await res.text();
  expect(csv).toContain(`,${first.code},Other,Cash,`);
  expect(csv).toContain(`,${second.code},Card,Card,`);
  expect(csv).toContain(`,${second.code},${FRIED},1,`);
});

test("更正付款方式：回应丢了、改选后再保存，按新的一次处理，提示和实际一致", async ({ page }) => {
  const { code } = await seated(page, 0);
  await payAndClear(page, code, "cash");

  await page.goto(`/branch/${branchId()}/closing`);
  const change = new RegExp(`^Change method: table ${code},`);
  await page.getByRole("button", { name: change }).last().click();
  const fix = page.getByRole("form", { name: change });
  await fix.getByText(t("Billing.methods.card"), { exact: true }).click();
  // 服务器收到并改了，回应在路上丢了。
  await page.route("**/closing**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  const save = fix.getByRole("button", { name: t("Closing.bills.save"), exact: true });
  await save.click();
  await expect.poll(async () => (await lastBill(code)).payment_method).toBe("card");
  await expect(save).toBeEnabled();
  await page.unroute("**/closing**");
  await fix.getByText(t("Billing.methods.other"), { exact: true }).click();
  await save.click();
  // 第一次其实已经改成刷卡：要说「刚被改过」，不能按旧键回成功、报「已改为其他」。
  await expect(page.getByText(t("Closing.bills.errors.changed"))).toBeVisible();
  expect((await lastBill(code)).payment_method).toBe("card");
});
