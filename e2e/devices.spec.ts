import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { qrTokenOf } from "./db";
import { ACCOUNTS, authFile } from "./env";
import { openTable, randomPhone, resetTable, tableCard, timeButtons } from "./helpers";
import { test } from "./https";
import { msg } from "./i18n";

// 真机引擎和尺寸（M8.4）：WebKit 的 iPhone、Chromium 的 Android（@phone），WebKit 的 iPad 横屏（@tablet）。
// 只走最要紧的几条路；细节用例仍在桌面 Chromium 的其他文件里。单独跑：见 README。
// E2E_SHOTS=<目录>：顺手把每个设备的关键画面截下来，给人看。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });

async function shot(page: Page, name: string) {
  if (!process.env.E2E_SHOTS) return;
  await page.waitForTimeout(350); // 弹层滑入、淡入
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${test.info().project.name}-${name}.png` });
}

/** 手机上的底线：不横向滚动；输入框、下拉框字号 ≥ 16px（小于它 iOS 一聚焦就放大整页）。 */
async function expectPhoneReady(page: Page, where: string) {
  const width = page.viewportSize()!.width;
  const problems = await page.evaluate((width) => {
    const zoomers = [...document.querySelectorAll<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea')]
      .filter((el) => el.checkVisibility() && parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => `${el.tagName} ${el.getAttribute("aria-label") ?? el.id} ${getComputedStyle(el).fontSize}`);
    const overflow = document.documentElement.scrollWidth - width;
    return overflow > 0 ? [...zoomers, `overflow ${overflow}px`] : zoomers;
  }, width);
  expect(problems, where).toEqual([]);
}

/** 键盘弹起、手机横过来时只剩这么高：第一个目标滚进可见区后，列出的目标都要整个看得见。 */
async function expectReachableWithKeyboard(page: Page, ...targets: Locator[]) {
  const full = page.viewportSize()!;
  await page.setViewportSize({ width: full.width, height: 380 });
  await targets[0]!.focus();
  await targets[0]!.scrollIntoViewIfNeeded(); // 真机上浏览器会把聚焦的框滚进可见区
  for (const target of targets) await expect(target).toBeInViewport({ ratio: 1 });
  await shot(page, "keyboard");
  await page.setViewportSize(full);
}

/** 弹层开着时，后面的页面锁住不跟着滚。 */
const expectScrollLocked = (page: Page) =>
  expect.poll(() => page.evaluate(() => [document.documentElement, document.body].some((el) => getComputedStyle(el).overflowY === "hidden"))).toBe(true);

/**
 * 弹层滑入完毕。还在滑的时候点里面的东西，慢机器上这一下可能不生效
 * （CI 的 Linux WebKit 上点「Steamed」没选上，加入购物车一直是灰的；本机复现不了）。
 */
const sheetSettled = (sheet: Locator) =>
  expect.poll(() => sheet.evaluate((el) => !el.hasAttribute("data-starting-style") && el.getAnimations().length === 0)).toBe(true);

/** 另开一个带员工登录态的页面（和被测设备同一个引擎）。 */
async function staffPage(browser: Browser, origin: string) {
  const context = await browser.newContext({ storageState: authFile("manager-en"), baseURL: origin, ignoreHTTPSErrors: true });
  return { context, page: await context.newPage() };
}

async function freeTableCode(staff: Page) {
  await staff.goto(`/branch/${branchId()}`);
  const free = staff.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).first();
  return (await free.getAttribute("aria-label"))!.split(",")[0]!;
}

test("@phone 首页 → 订座 → 确认页 → 改时间 → 取消", async ({ page }) => {
  await page.goto("/");
  await expectPhoneReady(page, "home");
  await shot(page, "home");
  await page.getByRole("link", { name: /Chinatown/ }).tap();
  await expect(page).toHaveURL(/\/book\/chinatown$/);
  await timeButtons(page).nth(3).tap();
  const name = page.getByLabel(t("Booking.name"), { exact: true });
  await expect(name).toBeVisible();
  // 返回键回到选时间，不离开订座页
  await page.goBack();
  await timeButtons(page).nth(3).tap();
  await name.fill("E2E device");
  await page.getByLabel(t("Booking.phone"), { exact: true }).fill(randomPhone());
  await expectPhoneReady(page, "details");
  await shot(page, "book-details");
  await button(page, t("Booking.confirm")).tap();
  await expect(page).toHaveURL(/\/book\/r\/[a-f0-9]+$/);
  await expect(page.getByRole("heading", { name: t("Booking.success.title.confirmed") })).toBeVisible();
  await expectPhoneReady(page, "confirmation");
  await shot(page, "confirmation");

  await button(page, t("Booking.manage.change")).tap();
  await timeButtons(page).nth(8).tap();
  await expectPhoneReady(page, "change");
  await page.getByRole("button", { name: new RegExp(`^${t("Booking.manage.changeTo", { when: "" }).trim()}`) }).tap();
  await expect(page.getByRole("status").filter({ hasText: t("Booking.manage.changedSave") })).toBeVisible();

  await button(page, t("Booking.manage.cancel")).tap();
  await button(page, t("Booking.manage.cancelConfirm")).tap();
  await expect(page.getByRole("heading", { name: t("Booking.success.title.cancelled") })).toBeVisible();
});

test("@phone 扫码 → 选规格写备注 → 购物车 → 下单 → 看进度 → 叫服务员 → 看账单", async ({ page, browser, secureOrigin }) => {
  const staff = await staffPage(browser, secureOrigin);
  const code = await freeTableCode(staff.page);
  await openTable(staff.page, branchId(), code);
  const sheet = page.getByRole("dialog");
  const rice = "Hainanese Chicken Rice";
  try {
    await page.goto(`/t/${await qrTokenOf(branchId(), code)}`);
    await expectPhoneReady(page, "menu");
    await shot(page, "menu");

    await button(page, t("Guest.add", { name: rice })).tap();
    await expectScrollLocked(page);
    await sheetSettled(sheet);
    await sheet.getByText("Steamed", { exact: true }).tap();
    await expect(sheet.getByRole("radio", { name: "Steamed" })).toBeChecked();
    await sheet.getByText("Braised egg", { exact: true }).tap();
    await expect(sheet.getByRole("checkbox", { name: "Braised egg" })).toBeChecked();
    const note = sheet.getByLabel(t("Guest.noteLabel"));
    await note.fill("less chilli");
    await expectPhoneReady(page, "dish sheet");
    await shot(page, "dish");
    const addToCart = sheet.getByRole("button", { name: t("Guest.addToCart") });
    await expectReachableWithKeyboard(page, note, addToCart);
    await addToCart.tap();

    await page.getByRole("button", { name: t("Guest.viewCart") }).tap();
    await expectScrollLocked(page);
    await expect(sheet.getByText(t("Guest.noteLine", { note: "less chilli" }), { exact: true })).toBeVisible();
    await expectPhoneReady(page, "cart");
    await shot(page, "cart");
    const send = button(sheet, t("Guest.send"));
    await expectReachableWithKeyboard(page, send);
    await send.tap();
    await expect(sheet.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
    await button(sheet, t("Guest.seeOrdered")).tap();
    await expect(sheet.getByText(t("Guest.status.submitted"), { exact: true })).toBeVisible();
    await shot(page, "ordered");
    await button(sheet, t("Guest.close")).tap();
    await expect(sheet).toBeHidden();

    await button(page, t("Guest.service.open")).tap();
    await sheetSettled(sheet);
    await button(sheet, t("Guest.service.callLabel", { what: t("Guest.service.kind.water") })).tap();
    await expect(sheet.getByText(t("Guest.service.onTheWay"), { exact: true })).toBeVisible();
    await shot(page, "service");
    await button(sheet, t("Guest.close")).tap();
    await expect(sheet).toBeHidden();

    // 购物车空了之后底栏整条是「已点」按钮，名字里还带单数，所以不按全名匹配。
    await page.getByRole("button", { name: t("Guest.viewOrdered") }).tap();
    await expect(sheet.getByText(t("Guest.billSoFar"), { exact: true })).toBeVisible();
    const askBill = button(sheet, t("Guest.askBill"));
    await expectReachableWithKeyboard(page, askBill);
    await askBill.tap();
    await expect(sheet.getByText(t("Guest.billAsked"), { exact: true })).toBeVisible();
    await shot(page, "bill");
  } finally {
    await resetTable(staff.page, branchId(), code);
    await staff.context.close();
  }
});

test("@phone 返回键关掉弹层，不留没反应的返回", async ({ page, browser, secureOrigin }) => {
  const staff = await staffPage(browser, secureOrigin);
  const code = await freeTableCode(staff.page);
  await openTable(staff.page, branchId(), code);
  const sheet = page.getByRole("dialog");
  const menu = `/t/${await qrTokenOf(branchId(), code)}`;
  const onMenu = () => expect(page).toHaveURL(new RegExp(`${menu}$`));
  /** 弹层用别的办法关掉后，等它那条历史记录退完（history.back 是异步的）。 */
  const settled = () => expect.poll(() => page.evaluate(() => window.history.state?.ptLayer ?? false)).toBe(false);
  const openers = {
    dish: () => button(page, t("Guest.details", { name: "Barley Water" })).tap(),
    filter: () => button(page, t("Guest.filters.open")).tap(),
    service: () => button(page, t("Guest.service.open")).tap(),
    cart: () => page.getByRole("button", { name: t("Guest.viewCart") }).tap(),
  };
  const open = async (which: keyof typeof openers) => {
    await openers[which]();
    await expect(sheet).toBeVisible();
    await sheetSettled(sheet);
  };
  try {
    await page.goto(menu);
    await button(page, t("Guest.add", { name: "Barley Water" })).tap();
    for (const which of ["dish", "filter", "service", "cart"] as const) {
      await open(which);
      await page.goBack();
      await expect(sheet).toBeHidden();
      await onMenu();
    }

    // 页面滚到一半时开关弹层：退掉历史记录不能让页面跳位置
    await page.evaluate(() => window.scrollTo({ top: 250, behavior: "instant" }));
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await open("cart");
    await button(sheet, t("Guest.close")).tap();
    await settled();
    await open("cart");
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

    // 按钮、Escape、「加入购物车」关掉的也要退掉记录；关了马上再开，返回键照样关得掉。
    await open("filter");
    await button(sheet, t("Guest.close")).tap();
    await expect(sheet).toBeHidden();
    await open("service");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await open("dish");
    await sheet.getByRole("button", { name: t("Guest.addToCart") }).tap();
    await expect(sheet).toBeHidden();
    await open("cart");
    await page.goBack();
    await expect(sheet).toBeHidden();
    // 返回之后再前进：不重新打开，也不留记录
    await page.goForward();
    await settled();
    await expect(sheet).toBeHidden();
    await onMenu();

    // 弹层开着时刷新：残留的那条自己退掉，再按一次返回就离开点单页（页面之前是空白页）
    await open("cart");
    await page.reload();
    await expect(page.getByRole("button", { name: t("Guest.viewCart") })).toBeVisible();
    await expect(sheet).toBeHidden();
    await settled();
    await page.goBack();
    await expect(page).toHaveURL("about:blank");

    // 弹层开着时这一餐结束了
    await page.goto(menu);
    await open("service");
    await resetTable(staff.page, branchId(), code);
    await expect(page.getByRole("heading", { name: t("Guest.ended.title") })).toBeVisible();
    await settled();
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
  } finally {
    await resetTable(staff.page, branchId(), code);
    await staff.context.close();
  }
});

test("@tablet 登录 → 开台 → 出单（全屏、提示音）→ 收款 → 时间轴 → 代客订座", async ({ page, browser, secureOrigin }) => {
  // 有些 iOS 浏览器没有 Fullscreen API：拿掉它，验证页面内全屏兜底。顺便记下 AudioContext 和 resume 次数。
  // 不断言「真的出声」：CI 机器没有声卡。
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype, "requestFullscreen", { value: undefined });
    const Real = window.AudioContext;
    const audio: { ctx?: AudioContext; resumes: number } = { resumes: 0 };
    Object.assign(window, { __audio: audio });
    window.AudioContext = class extends Real {
      constructor() {
        super();
        audio.ctx = this;
      }
      resume() {
        audio.resumes++;
        return super.resume();
      }
    };
  });
  type Audio = { __audio: { ctx?: AudioContext; resumes: number } };
  const resumes = () => page.evaluate(() => (window as unknown as Audio).__audio.resumes);

  // 真的走一遍登录页（WebKit 收下了带 Secure 的会话 cookie）。
  await page.goto("/login");
  await page.getByLabel(t("Auth.email"), { exact: true }).fill(ACCOUNTS["manager-en"].email);
  await page.getByLabel(t("Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
  await button(page, t("Auth.submit")).tap();
  await expect(page).not.toHaveURL(/\/login/);

  const code = await freeTableCode(page);
  await tableCard(page, code, "free").getByRole("button", { name: t("FloorBoard.open"), exact: true }).tap();
  await sheetSettled(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).tap();
  await expect(tableCard(page, code, "dining")).toBeVisible();
  await shot(page, "floor");

  try {
    // 食客的手机点一杯
    const guest = await browser.newContext({ viewport: { width: 390, height: 700 }, baseURL: secureOrigin, ignoreHTTPSErrors: true });
    const phone = await guest.newPage();
    await phone.goto(`/t/${await qrTokenOf(branchId(), code)}`);
    await button(phone, t("Guest.add", { name: "Barley Water" })).tap();
    await phone.getByRole("button", { name: t("Guest.viewCart") }).tap();
    await sheetSettled(phone.getByRole("dialog"));
    await button(phone.getByRole("dialog"), t("Guest.send")).tap();
    await expect(phone.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
    await guest.close();

    await page.goto(`/branch/${branchId()}/kitchen`);
    const ticket = page.getByRole("article").filter({ has: page.getByRole("heading", { name: code, exact: true }) });
    await expect(ticket).toBeVisible();
    await button(page, t("Kitchen.full.enter")).tap(); // 第一下点击同时解锁声音
    await expect.poll(() => page.evaluate(() => !!(window as unknown as Audio).__audio.ctx)).toBe(true);
    const board = page.getByRole("heading", { name: t("Kitchen.title") }).locator("xpath=../../..");
    await expect.poll(() => board.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize()! });
    await shot(page, "kitchen-full");
    // iOS 切后台、来电话后声音被系统停掉，状态是 "interrupted"（模拟器造不出来，这里伪造）：下一次点击要去接回来
    await page.evaluate(() => Object.defineProperty((window as unknown as Audio).__audio.ctx, "state", { get: () => "interrupted" }));
    const before = await resumes();
    await ticket.getByRole("button", { name: t("Kitchen.serveLine", { name: "Barley Water", quantity: 1 }), exact: true }).tap();
    await expect.poll(resumes).toBeGreaterThan(before);
    await expect(ticket).toBeHidden(); // 唯一一道出了，整张票移到「最近已出」
    await button(page, t("Kitchen.full.exit")).tap();
    await shot(page, "kitchen");

    await page.goto(`/branch/${branchId()}`);
    await tableCard(page, code, "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).tap();
    const bill = page.getByRole("dialog");
    // 返回手势关账单面板，人还在桌态页
    await page.goBack();
    await expect(bill).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/branch/${branchId()}$`));
    await tableCard(page, code, "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).tap();
    await bill.getByRole("radio", { name: t("Billing.methods.cash") }).tap();
    await shot(page, "bill");
    await bill.getByRole("button", { name: new RegExp(`^${t("Billing.markPaid", { amount: "" }).trim()}`) }).tap();
    await expect(tableCard(page, code, "cleaning")).toBeVisible();
  } finally {
    await resetTable(page, branchId(), code);
  }

  await page.goto(`/branch/${branchId()}/reservations`);
  await button(page, t("Reservations.views.timeline")).tap();
  const timeline = page.getByRole("group", { name: t("Reservations.timeline.label"), exact: true });
  await expect(timeline.locator("[data-table]").first()).toBeVisible();
  // 横向滚到头：桌号列仍贴在左边
  await timeline.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  expect(await timeline.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  const label = timeline.locator("[data-table] > div").first();
  expect((await label.boundingBox())!.x - (await timeline.boundingBox())!.x).toBeLessThan(2);
  await shot(page, "timeline");

  // 日期框上盖着透明的原生控件：整个框都要点得中
  const dateInput = page.getByLabel(t("Reservations.pickDate"), { exact: true });
  const [hit, frame] = [(await dateInput.boundingBox())!, (await dateInput.locator("..").boundingBox())!];
  expect(frame.height - hit.height).toBeLessThanOrEqual(2);
  expect(frame.width - hit.width).toBeLessThanOrEqual(2);

  await timeline.locator("[data-gap]").first().tap();
  const form = page.getByRole("dialog");
  await form.getByRole("group", { name: t("Booking.date"), exact: true }).getByRole("button").nth(7).tap();
  await form.getByRole("group", { name: t("Reservations.slotsLabel"), exact: true }).getByRole("button").first().tap();
  await form.getByLabel(t("Reservations.form.name"), { exact: true }).fill("E2E iPad");
  await form.getByLabel(t("Reservations.form.phone"), { exact: true }).fill(randomPhone());
  await shot(page, "new-booking");
  await form.locator('button[type="submit"]').tap();
  await expect(form).toBeHidden();
});
