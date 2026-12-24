import AxeBuilder from "@axe-core/playwright";
import { devices, expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { qrTokenOf, query } from "./db";
import { authFile, BASE_URL } from "./env";
import { busyBranchId, guestPhone, randomPhone, resetTable, tableCard, timeButtons } from "./helpers";
import { localeTag, msg, type Locale } from "./i18n";

// 全部页面扫一遍（数据是按 pnpm demo 同一套造的忙时门店）：
//   axe：亮色全规则、暗色再查一遍对比度，弹层开着也查；不许有 serious / critical。
//   版式：360 / 375 / 768 / 1024 都不横向滚动。
//   触控：食客页、现场页（桌态、出单、订座）、总部菜单和桌台设置的可点目标实际点按区域 ≥ 44×44。
// 另外用纯键盘走一遍 订座 → 开台 → 点单 → 出菜 → 结账。
// 问题收集到一起最后一次性断言，一次运行就能看到全部。

const WIDTHS = [360, 375, 768, 1024];
const NO_MOTION = "*,*::before,*::after{animation:none!important;transition:none!important}";

/** 点按区域允许小于 44px 的例外。只放说得清理由的。 */
const SMALL_OK: { selector: string; why: string }[] = [
  { selector: "p a[href]", why: "句子里的文字链接（WCAG 2.5.8 的行内例外）" },
];

type Visit = { path: string; live?: boolean; then?: (page: Page) => Promise<void> };
type Check = { axe: boolean; targets: boolean };

async function settle(page: Page) {
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await expect(page.locator("h1:visible, h2:visible").first()).toBeVisible();
  await page.addStyleTag({ content: NO_MOTION });
}

async function axe(page: Page, where: string, findings: Set<string>) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    const builder = new AxeBuilder({ page }).exclude("[data-sonner-toaster]");
    // 换主题只换颜色，结构类规则在亮色下已经查过。
    if (theme === "dark") builder.withRules(["color-contrast"]);
    for (const v of (await builder.analyze()).violations) {
      if (v.impact !== "serious" && v.impact !== "critical") continue;
      const nodes = v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`.trim());
      findings.add(`axe ${where} [${theme}] ${v.id} ×${v.nodes.length}: ${nodes.join(" | ")}`);
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** 当前视口下：横向溢出，以及（targets 时）实际点按区域不足 44px 的目标。弹层开着只看弹层。 */
async function measure(page: Page, targets: boolean) {
  return page.evaluate(
    async ({ targets, allow }) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const small: string[] = [];
      if (!targets) return { overflow, small };
      const root: ParentNode = document.querySelector('[role="dialog"]') ?? document.body;
      const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="menuitem"]';
      const scroll = { x: window.scrollX, y: window.scrollY };
      for (const el of root.querySelectorAll<HTMLElement>(selector)) {
        // 单选 / 复选框点的是整行标签
        const target = el.matches('input[type="radio"], input[type="checkbox"]') ? (el.closest("label") ?? el) : el;
        if (!target.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        if (target.closest('nextjs-portal, [data-sonner-toaster], .sr-only, [inert], [aria-hidden="true"]')) continue;
        if (allow.some((s) => target.matches(s))) continue;
        let r = target.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue; // 视觉上隐藏（键盘专用）
        if (r.width >= 43.5 && r.height >= 43.5) continue;
        // 看着小，也许用伪元素扩大了点按区域：在 44×44 的四个边上实际点测。
        target.scrollIntoView({ block: "center", inline: "center" });
        r = target.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hits = [[cx - 21.5, cy], [cx + 21.5, cy], [cx, cy - 21.5], [cx, cy + 21.5]].every(([x, y]) => {
          const hit = document.elementFromPoint(x!, y!);
          return !!hit && (target === hit || target.contains(hit));
        });
        if (!hits) small.push(`${target.tagName.toLowerCase()} "${(target.getAttribute("aria-label") ?? target.textContent ?? "").trim().slice(0, 40)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      window.scrollTo(scroll.x, scroll.y);
      return { overflow, small };
    },
    { targets, allow: SMALL_OK.map((a) => a.selector) },
  );
}

async function inspect(page: Page, where: string, check: Check, findings: Set<string>, widths = WIDTHS) {
  const original = page.viewportSize()!;
  const small = new Map<string, number[]>();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 768 });
    const result = await measure(page, check.targets);
    if (result.overflow > 0) findings.add(`横向溢出 ${where} @${width}: ${result.overflow}px`);
    for (const s of result.small) small.set(s, [...(small.get(s) ?? []), width]);
  }
  for (const [what, at] of small) findings.add(`小于 44px ${where} @${at.join("/")}: ${what}`);
  await page.setViewportSize(original);
  if (check.axe) await axe(page, where, findings);
}

async function sweep(page: Page, locale: Locale, visits: Visit[], targets: (v: Visit) => boolean, findings: Set<string>) {
  for (const visit of visits) {
    await page.goto(visit.path);
    await visit.then?.(page);
    await settle(page);
    // axe 只在英文下跑（中文是同一套结构和颜色），版式两种语言都量。
    await inspect(page, `${locale} ${visit.path}${visit.then ? " (视图)" : ""}`, { axe: locale === "en", targets: targets(visit) }, findings);
  }
}

async function staffPage(browser: Browser, account: Parameters<typeof authFile>[0], locale: Locale) {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authFile(account), locale: localeTag[locale], viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
  return { context, page: await context.newPage() };
}

async function bookAsGuest(page: Page, locale: Locale) {
  await page.goto("/book/e2e-busy");
  await timeButtons(page, locale).nth(2).click();
  await page.getByLabel(msg(locale, "Booking.name"), { exact: true }).fill("E2E a11y");
  await page.getByLabel(msg(locale, "Booking.phone"), { exact: true }).fill(randomPhone());
  await page.getByRole("button", { name: msg(locale, "Booking.confirm"), exact: true }).click();
  await expect(page).toHaveURL(/\/book\/r\//);
  return new URL(page.url()).pathname;
}

for (const locale of ["en", "zh"] as const) {
  test(`全部页面：版式、点按目标、axe（${locale}）`, async ({ browser }) => {
    test.setTimeout(180_000);
    const t = (key: string, vars?: Record<string, string | number>) => msg(locale, key, vars);
    const findings = new Set<string>();
    const branch = busyBranchId();
    const [member] = await query<{ id: number }>("select id from members order by id limit 1");
    const [item] = await query<{ id: number }>("select id from menu_items order by id limit 1");

    const phone = await guestPhone(browser, locale);
    const manager = await staffPage(browser, `busy-${locale}`, locale);
    const admin = await staffPage(browser, locale === "en" ? "admin" : "admin-zh", locale);
    try {
      const confirmation = await bookAsGuest(phone.page, locale);
      await sweep(
        phone.page,
        locale,
        [
          { path: "/" },
          { path: "/book" },
          { path: "/book/e2e-busy" },
          { path: confirmation },
          { path: `/t/${await qrTokenOf(branch, "A3")}` },
          { path: `/t/${await qrTokenOf(branch, "A15")}` }, // 没开台
          { path: "/login" },
          { path: "/no-such-page" },
        ],
        () => true,
        findings,
      );

      const settings = ["setup", "hours", "special-dates", "booking-rules", "tax", "tables", "tables/qr", "staff"];
      await sweep(
        manager.page,
        locale,
        [
          { path: `/branch/${branch}`, live: true },
          { path: `/branch/${branch}/kitchen`, live: true },
          { path: `/branch/${branch}/reservations`, live: true },
          { path: `/branch/${branch}/reservations`, live: true, then: (p) => p.getByRole("button", { name: t("Reservations.views.timeline"), exact: true }).click() },
          { path: `/branch/${branch}/reservations`, live: true, then: (p) => p.getByRole("button", { name: new RegExp(`^${t("Reservations.views.waitlist")}`) }).click() },
          { path: `/branch/${branch}/menu` },
          ...settings.map((s) => ({ path: `/branch/${branch}/settings/${s}`, live: s === "tables" })),
          { path: "/hq" }, // 经理打开总部页：403
        ],
        (v) => !!v.live,
        findings,
      );

      await sweep(
        admin.page,
        locale,
        ["/hq", "/hq/branches", "/hq/branches/new", `/hq/branches/${branch}`, "/hq/menu", "/hq/menu/items/new", `/hq/menu/items/${item!.id}`, "/hq/members", `/hq/members/${member!.id}`, "/hq/staff"].map((path) => ({ path, live: path.startsWith("/hq/menu") })),
        (v) => !!v.live,
        findings,
      );
    } finally {
      await Promise.all([phone.context.close(), manager.context.close(), admin.context.close()]);
    }
    expect([...findings]).toEqual([]);
  });
}

test("弹层开着：axe 和点按目标", async ({ browser }) => {
  const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
  const findings = new Set<string>();
  const branch = busyBranchId();
  const phone = await guestPhone(browser, "en");
  const manager = await staffPage(browser, "busy-en", "en");
  const admin = await staffPage(browser, "admin", "en");
  const guest = phone.page;
  const staff = manager.page;

  /** 打开一个弹层 → 检查 → Esc 关掉。 */
  const layer = async (page: Page, where: string, open: () => Promise<void>, targets = true) => {
    await open();
    const top = page.locator('[role="dialog"], [role="menu"]').last();
    await expect(top).toBeVisible();
    await settle(page);
    await inspect(page, `弹层 ${where}`, { axe: true, targets }, findings, [page.viewportSize()!.width]);
    await page.keyboard.press("Escape");
    await expect(top).toBeHidden();
  };

  try {
    await guest.goto("/book/e2e-busy");
    await timeButtons(guest, "en").nth(2).click();
    await settle(guest);
    await inspect(guest, "订座第 2 步", { axe: true, targets: true }, findings, [375]);

    await guest.goto(`/t/${await qrTokenOf(branch, "A3")}`);
    await settle(guest);
    await layer(guest, "菜品详情", () => guest.getByRole("button", { name: t("Guest.details", { name: "Hainanese Chicken Rice" }), exact: true }).click());
    await guest.getByRole("button", { name: t("Guest.add", { name: "Barley Water" }), exact: true }).click();
    await layer(guest, "购物车", () => guest.getByRole("button", { name: t("Guest.viewCart") }).click());
    await layer(guest, "已点", async () => {
      await guest.getByRole("button", { name: t("Guest.viewCart") }).click();
      await guest.getByRole("tab", { name: t("Guest.orderedTab") }).click();
    });
    await layer(guest, "叫服务员", () => guest.getByRole("button", { name: t("Guest.service.open"), exact: true }).click());
    await layer(guest, "筛选", () => guest.getByRole("button", { name: t("Guest.filters.open"), exact: true }).click());

    await staff.goto(`/branch/${branch}`);
    await settle(staff);
    await layer(staff, "开台", () => tableCard(staff, "A15", "free").getByRole("button", { name: t("FloorBoard.open"), exact: true }).click());
    await layer(staff, "桌台面板", () => staff.getByRole("button", { name: t("FloorBoard.details", { code: "A3" }), exact: true }).click());
    await layer(staff, "账单", () => tableCard(staff, "A3", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click());

    await staff.goto(`/branch/${branch}/reservations`);
    await settle(staff);
    await layer(staff, "员工新建订座", () => staff.getByRole("button", { name: t("Reservations.newBooking") }).first().click());
    await staff.getByRole("button", { name: new RegExp(`^${t("Reservations.views.waitlist")}`) }).click();
    await layer(staff, "登记候位", () => staff.getByRole("button", { name: t("Waitlist.add"), exact: true }).first().click());

    await admin.page.goto("/hq/menu");
    await settle(admin.page);
    await layer(admin.page, "⌘K", () => admin.page.keyboard.press("ControlOrMeta+k"));
  } finally {
    await Promise.all([phone.context.close(), manager.context.close(), admin.context.close()]);
  }
  expect([...findings]).toEqual([]);
});

// ---------- 纯键盘 ----------

/** 焦点看得出来吗：聚焦和失焦时，它自己（或包着它、紧挨着它的元素）的样子要有区别。 */
async function expectFocusVisible(page: Page, what: string) {
  const visible = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const around = [el, el.closest("label"), el.nextElementSibling, el.parentElement].filter((n): n is HTMLElement => n instanceof HTMLElement);
    const look = () =>
      around
        .map((n) => {
          const s = getComputedStyle(n);
          return [s.outlineStyle === "none" ? "" : `${s.outlineWidth} ${s.outlineColor}`, s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join();
        })
        .join("|");
    const focused = look();
    el.blur();
    const blurred = look();
    el.focus({ preventScroll: true });
    return focused !== blurred;
  });
  expect(visible, `焦点可见：${what}`).toBe(true);
}

/** 只用 Tab 走到目标。 */
async function tabTo(page: Page, target: Locator, what: string) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 150; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return expectFocusVisible(page, what);
  }
  throw new Error(`Tab 走不到：${what}`);
}

/** 弹层：焦点在里面、Tab 出不去；Esc 关掉后焦点回到打开它的按钮。 */
async function expectModal(page: Page, trigger: Locator, what: string) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  await expect.poll(inside, { message: `${what}：打开后焦点进弹层` }).toBe(true);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    // 焦点陷阱用的哨兵元素在弹层外面，聚焦到它会立刻弹回来。
    await expect.poll(inside, { message: `${what}：第 ${i + 1} 次 Tab 后焦点跑出弹层`, timeout: 1_000 }).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger, `${what}：关掉后焦点回到原处`).toBeFocused();
}

test("快捷跳转：Tab 出不去，Esc 关掉后焦点回到按钮；弹层开着时也能叫出来", async ({ browser }) => {
  const manager = await staffPage(browser, "busy-en", "en");
  const staff = manager.page;
  try {
    await staff.goto(`/branch/${busyBranchId()}`);
    await settle(staff);
    const trigger = staff.getByRole("button", { name: new RegExp(`^${msg("en", "StaffShell.quickJump")}`) });
    await trigger.click();
    await expectModal(staff, trigger, "快捷跳转");

    // 桌台面板开着时按 ⌘K：能直接打字；Esc 只关掉上面这层。
    await staff.getByRole("button", { name: msg("en", "FloorBoard.details", { code: "A3" }), exact: true }).click();
    const sheet = staff.locator('[data-slot="sheet-content"]');
    await expect(sheet).toBeVisible();
    await staff.keyboard.press("ControlOrMeta+k");
    const input = staff.getByPlaceholder(msg("en", "StaffShell.quickJump"));
    await expect(input).toBeFocused();
    await staff.keyboard.type("kitchen");
    await expect(input).toHaveValue("kitchen");
    await staff.keyboard.press("Escape");
    await expect(input).toBeHidden();
    await expect(sheet).toBeVisible();
  } finally {
    await manager.context.close();
  }
});

test("纯键盘：订座 → 开台 → 点单 → 出菜 → 结账", async ({ browser }) => {
  const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
  const branch = busyBranchId();
  const phone = await guestPhone(browser, "en");
  const manager = await staffPage(browser, "busy-en", "en");
  const guest = phone.page;
  const staff = manager.page;
  const button = (page: Page | Locator, name: string | RegExp) => page.getByRole("button", { name, exact: true });
  const press = (page: Page) => page.keyboard.press("Enter");

  try {
    // 订座
    await guest.setViewportSize(devices["Desktop Chrome"].viewport);
    await guest.goto("/book/e2e-busy");
    await settle(guest);
    await tabTo(guest, timeButtons(guest).nth(2), "时间");
    await press(guest);
    await tabTo(guest, guest.getByLabel(t("Booking.name"), { exact: true }), "姓名");
    await guest.keyboard.type("E2E keyboard");
    await tabTo(guest, guest.getByLabel(t("Booking.phone"), { exact: true }), "手机号");
    await guest.keyboard.type(randomPhone());
    await tabTo(guest, button(guest, t("Booking.confirm")), "确认订座");
    await press(guest);
    await expect(guest).toHaveURL(/\/book\/r\//);

    // 开台
    await staff.goto(`/branch/${branch}`);
    await settle(staff);
    const open = button(tableCard(staff, "A15", "free"), t("FloorBoard.open"));
    await tabTo(staff, open, "开台");
    await press(staff);
    await expectModal(staff, open, "开台弹层");
    await press(staff);
    await tabTo(staff, button(staff.getByRole("dialog"), t("FloorBoard.openAction")), "确认开台");
    await press(staff);
    await expect(tableCard(staff, "A15", "dining")).toBeVisible();

    // 点单
    await guest.goto(`/t/${await qrTokenOf(branch, "A15")}`);
    await settle(guest);
    await tabTo(guest, button(guest, t("Guest.add", { name: "Barley Water" })), "加薏米水");
    await press(guest);
    const rice = button(guest, t("Guest.add", { name: "Hainanese Chicken Rice" }));
    await tabTo(guest, rice, "加海南鸡饭");
    await press(guest);
    await expectModal(guest, rice, "菜品弹层");
    await press(guest);
    const sheet = guest.getByRole("dialog");
    await tabTo(guest, sheet.getByRole("radio").first(), "做法");
    await guest.keyboard.press("Space");
    await tabTo(guest, sheet.getByRole("button", { name: t("Guest.addToCart") }), "加入购物车");
    await press(guest);
    await expect(sheet).toBeHidden();
    const cart = guest.getByRole("button", { name: t("Guest.viewCart") });
    await tabTo(guest, cart, "看购物车");
    await press(guest);
    await expectModal(guest, cart, "购物车");
    await press(guest);
    await tabTo(guest, sheet.getByRole("button", { name: t("Guest.send") }), "发送到厨房");
    await press(guest);
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();

    // 出菜
    await staff.goto(`/branch/${branch}/kitchen`);
    await settle(staff);
    const ticket = staff.getByRole("article").filter({ has: staff.getByRole("heading", { name: "A15", exact: true }) });
    await tabTo(staff, button(ticket, t("Kitchen.serveLine", { name: "Barley Water", quantity: 1 })), "出一道");
    await press(staff);
    await expect(button(ticket, t("Kitchen.undoLine", { name: "Barley Water" }))).toBeVisible();
    await tabTo(staff, ticket.getByRole("button", { name: t("Kitchen.markServed") }), "整单已出");
    await press(staff);
    await expect(ticket.getByRole("button", { name: t("Kitchen.markServed") })).toBeHidden();

    // 结账
    await staff.goto(`/branch/${branch}`);
    await settle(staff);
    const bill = button(tableCard(staff, "A15", "dining"), t("FloorBoard.bill"));
    await tabTo(staff, bill, "结账");
    await press(staff);
    const panel = staff.getByRole("dialog");
    await expect(panel.getByTestId("bill-total")).toBeVisible();
    await expectModal(staff, bill, "账单弹层");
    await press(staff);
    await expect(panel.getByTestId("bill-total")).toBeVisible();
    await tabTo(staff, panel.getByRole("radio", { name: t("Billing.methods.cash") }), "现金");
    await staff.keyboard.press("Space");
    await tabTo(staff, panel.getByRole("button", { name: new RegExp(`^${t("Billing.markPaid", { amount: "" }).trim()}`) }), "确认收款");
    await press(staff);
    await expect(tableCard(staff, "A15", "cleaning")).toBeVisible();
  } finally {
    await resetTable(staff, branch, "A15");
    await Promise.all([phone.context.close(), manager.context.close()]);
  }
});
