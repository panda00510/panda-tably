import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { ACCOUNTS, authFile, E2E_DATABASE_URL } from "./env";
import { qrTokenOf, query } from "./db";
import { guestPhone, openTable, raceBranchId, resetTable, timeButtons } from "./helpers";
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

test.describe("改小桌台", () => {
  test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });
  const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

  test("桌上还有坐不下的预订：不保存，说明有几个、请先换桌（D45）", async ({ page }) => {
    const name = `E2E shrink ${Date.now() % 100000}`;
    await page.goto(`/branch/${branchId()}/reservations`);
    await page.getByRole("button", { name: t("Reservations.views.timeline"), exact: true }).click();
    const row = page.locator("[data-table]").first();
    const code = (await row.getAttribute("data-table"))!;
    await row.locator("[data-gap]").last().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
    await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill(phone());
    await sheet.locator('button[type="submit"]:not([disabled])').click();
    const block = row.locator("[data-booking]").filter({ hasText: name });
    await expect(block).toBeVisible();

    await page.goto(`/branch/${branchId()}/settings/tables`);
    await page.getByRole("button", { name: new RegExp(`(^|[^A-Za-z0-9])${code}(?![0-9])`) }).first().click();
    await page.getByLabel(t("TablesEditor.capacityMin"), { exact: true }).fill("1");
    await page.getByLabel(t("TablesEditor.capacityMax"), { exact: true }).fill("1");
    await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
    await expect(page.getByText(/unfinished booking.+larger than the new max/)).toBeVisible();

    // 撤销预订，还原给后面的用例。
    await page.goto(`/branch/${branchId()}/reservations`);
    await block.click();
    await sheet.getByRole("button", { name: t("Reservations.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("Reservations.cancel"), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: t("Reservations.cancelAction"), exact: true }).click();
    await expect(block).toHaveCount(0);
  });
});

test.describe("轮询", () => {
  test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });
  const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

  // 接口的回应在真实数据上改：加一条半小时后的预订，或者当作断线 / 登录过期。标签页切回来会立刻补一次，不用等 20 秒。
  test("断线和登录过期有提示、保留最后的数据；平板时钟快 3 小时也不误报迟到", async ({ page }) => {
    const name = `E2E poll ${Date.now() % 100000}`;
    let mode: "ok" | "offline" | "expired" = "ok";
    await page.route("**/api/branch/*/reservations*", async (route) => {
      if (mode === "offline") return route.abort();
      if (mode === "expired") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
      const response = await route.fetch();
      const data = await response.json();
      const booking = { id: 999_999_999, guestName: name, phone: "+6591234567", partySize: 2, startAt: data.now + 30.5 * 60_000, endAt: data.now + 120 * 60_000, status: "confirmed", locale: "en", note: null, table: null };
      return route.fulfill({ response, json: { ...data, rows: [...data.rows, booking] } });
    });
    const wake = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await page.clock.install({ time: Date.now() + 3 * 3_600_000 });
    await page.goto(`/branch/${branchId()}/reservations`);
    expect(await page.evaluate(() => Date.now())).toBeGreaterThan(Date.now() + 2 * 3_600_000);
    const row = page.getByRole("listitem").filter({ hasText: name });
    await expect(row).toContainText(t("Reservations.dueIn", { duration: t("Duration.minutes", { m: 30 }) }));

    mode = "offline";
    await wake();
    await expect(page.getByText(t("Reservations.offline"))).toBeVisible();
    await expect(row).toBeVisible();

    mode = "ok";
    await wake();
    await expect(page.getByText(t("Reservations.offline"))).toHaveCount(0);

    mode = "expired";
    await wake();
    await expect(page.getByText(t("SessionExpired.body"))).toBeVisible();
    await expect(page.getByRole("button", { name: t("SessionExpired.action") })).toHaveAttribute("href", /login\?next=/);
    await expect(row).toBeVisible();
  });
});

test.describe("登录过期", () => {
  test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });
  const t = (key: string) => msg("en", key);

  test("看别的日期时登录过期：从提示条重新登录后回到那一天", async ({ page, context }) => {
    await page.goto(`/branch/${branchId()}/reservations`);
    await page.getByRole("button", { name: t("Reservations.nextDay"), exact: true }).click();
    await expect(page).toHaveURL(/\?date=\d{4}-\d{2}-\d{2}$/);
    const viewing = page.url();

    await context.clearCookies(); // 登录真的失效；切回标签页立刻轮询一次，收到 401
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("button", { name: t("SessionExpired.action"), exact: true }).click();
    await page.getByLabel(t("Auth.email"), { exact: true }).fill(ACCOUNTS["manager-en"].email);
    await page.getByLabel(t("Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
    await page.getByRole("button", { name: t("Auth.submit"), exact: true }).click();
    await expect(page).toHaveURL(viewing);
  });
});

test.describe("删区域撞上别人加桌", () => {
  test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });

  test.afterEach(async () => {
    await query(`delete from dining_tables where area_id in (select id from dining_areas where name->>'en' = 'Doomed')`);
    await query(`delete from dining_areas where name->>'en' = 'Doomed'`);
  });

  test("确认删区域时里面刚被加了桌：不删，页面换成最新的并说明还有几张", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Doomed"}', 999) returning id`, [branchId()]);
    await page.goto(`/branch/${branchId()}/settings/tables`);
    await page.getByRole("tab", { name: /^Doomed/ }).click();
    await page.getByRole("button", { name: msg("en", "TablesEditor.areaActions", { area: "Doomed" }), exact: true }).click();
    await page.getByRole("menuitem", { name: msg("en", "TablesEditor.deleteArea"), exact: true }).click();
    const dialog = page.getByRole("alert").filter({ has: page.getByRole("button", { name: msg("en", "TablesEditor.deleteArea"), exact: true }) });
    await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token) values (1, $1, $2, 'ZZ9', 1, 2, 'e2e-doomed-area-token')`, [branchId(), area!.id]);
    await dialog.getByRole("button", { name: msg("en", "TablesEditor.deleteArea"), exact: true }).click();
    await expect(page.getByText(/^This area still has 1 table /)).toBeVisible();
  });
});

test.describe("旧平板上改订座资料", () => {
  test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });
  const t = (key: string) => msg("en", key);

  test("编辑面板开着时同事加了备注、改了人数：这边只改姓名，保存后两样都还在", async ({ page }) => {
    const name = `E2E stale ${Date.now() % 100000}`;
    await page.goto(`/branch/${branchId()}/reservations`);
    await page.getByRole("button", { name: t("Reservations.views.timeline"), exact: true }).click();
    const row = page.locator("[data-table]").first();
    await row.locator("[data-gap]").last().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
    await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill(phone());
    await sheet.locator('button[type="submit"]:not([disabled])').click();
    const block = row.locator("[data-booking]").filter({ hasText: name });
    await block.click();
    await sheet.getByRole("button", { name: t("Reservations.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("Reservations.editDetails"), exact: true }).click();
    const nameBox = sheet.getByLabel(t("Reservations.form.name"), { exact: true });
    await expect(nameBox).toHaveValue(name);

    // 「同事」在另一台平板上改了同一条。
    await query("update reservations set note = 'peanut allergy', party_size = 1 where guest_name = $1", [name]);
    await nameBox.fill(`${name} Jr`);
    await sheet.getByRole("button", { name: t("Reservations.edit.submit"), exact: true }).click();
    const saved = () => query<{ note: string | null; party_size: number }>("select note, party_size from reservations where guest_name = $1", [`${name} Jr`]);
    await expect.poll(saved).toEqual([{ note: "peanut allergy", party_size: 1 }]);

    // 撤销预订，还原给后面的用例。
    await block.click();
    await sheet.getByRole("button", { name: t("Reservations.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("Reservations.cancel"), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: t("Reservations.cancelAction"), exact: true }).click();
    await expect(block).toHaveCount(0);
  });
});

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

test.describe("食客订座页", () => {
  // Next 保留离开过的页面：订成功后再回来必须是空白的第 1 步，不是上次的表单和灰着的按钮。
  test("订成功后点「再订一次」或按返回，回到空白的第 1 步，能接着订", async ({ browser }) => {
    const { context, page } = await guestPhone(browser);
    const times = timeButtons(page);
    const confirm = page.getByRole("button", { name: msg("en", "Booking.confirm"), exact: true });
    const name = page.getByLabel(msg("en", "Booking.name"), { exact: true });
    const book = async () => {
      await times.nth(3).click();
      await expect(name).toHaveValue("");
      await name.fill("E2E again");
      await page.getByLabel(msg("en", "Booking.phone"), { exact: true }).fill(phone());
      await confirm.click();
      await expect(page).toHaveURL(/\/book\/r\//);
    };
    await page.goto("/book/e2e-busy");
    await book();
    await page.getByRole("link", { name: msg("en", "Booking.success.again"), exact: true }).click();
    await book();
    await page.goBack();
    await book();
    await context.close();
  });
});

// M12：订座 / 取消 / 改时间走可中断的接口。请求一直没回应、办成了但回应丢了、超时后重试、断网、连点——都只订一条。
test.describe("食客订座：弱网", () => {
  const POSTS = "**/api/book/*/reservations";
  const b = (key: string, vars?: Record<string, string | number>) => msg("en", `Booking.${key}`, vars);
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const nameBox = (page: Page) => page.getByLabel(b("name"), { exact: true });
  const offlineNotice = (page: Page) => page.getByText(b("alerts.networkTitle"), { exact: true });
  const count = async (name: string) => (await query<{ n: number }>("select count(*)::int as n from reservations where guest_name = $1", [name]))[0]!.n;

  /** 打开订座页、选明天第 slot 个时间、填好联系方式，停在「确认订座」上。 */
  async function fill(page: Page, name: string, slot: number) {
    await page.goto("/book/e2e-busy");
    await page.getByRole("button", { name: new RegExp(`^${b("tomorrow")}`) }).click();
    await timeButtons(page).nth(slot).click();
    await nameBox(page).fill(name);
    await page.getByLabel(b("phone"), { exact: true }).fill(phone());
    return button(page, b("confirm"));
  }

  /** 请求照常送到服务器办完，回应不给页面：abort = 连接断了；hang = 一直不回。 */
  const lose = (page: Page, pattern: string, how: "abort" | "hang") =>
    page.route(pattern, async (route) => {
      await route.fetch();
      if (how === "abort") await route.abort("failed");
    });

  for (const [how, reaches] of [["请求一直没回应", false], ["办成了但一直没回应", true]] as const) {
    test(`${how}：超时后按钮恢复，原样再点，只订一条`, async ({ browser }) => {
      const { context, page } = await guestPhone(browser);
      const name = `E2E hang ${reaches} ${Date.now() % 1_000_000}`;
      const confirm = await fill(page, name, reaches ? 5 : 4);
      if (reaches) await lose(page, POSTS, "hang");
      else await page.route(POSTS, () => {});
      await confirm.click();
      await expect(button(page, b("confirming"))).toBeDisabled();
      await expect(offlineNotice(page)).toBeVisible({ timeout: 20_000 });
      await expect(confirm).toBeEnabled();
      expect(await count(name)).toBe(reaches ? 1 : 0);
      await page.unroute(POSTS);
      await confirm.click();
      await expect(page).toHaveURL(/\/book\/r\//);
      expect(await count(name)).toBe(1);
      await context.close();
    });
  }

  test("回应丢了、刷新页面：提示上一次已经订上了并跳到确认页；浏览器里没留姓名电话", async ({ browser }) => {
    const { context, page } = await guestPhone(browser);
    const name = `E2E reload ${Date.now() % 1_000_000}`;
    const confirm = await fill(page, name, 6);
    const mobile = await page.getByLabel(b("phone"), { exact: true }).inputValue();
    await lose(page, POSTS, "abort");
    await confirm.click();
    await expect(offlineNotice(page)).toBeVisible();
    const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
    expect(stored).toContain("booking-pending:e2e-busy");
    expect(stored).not.toContain(name);
    // 查实际填的号码：随机的去重键里也可能碰巧有一串像手机号的数字。
    expect(stored).not.toContain(mobile);

    await page.reload();
    await expect(page.getByText(b("alreadyBooked"), { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/book\/r\//);
    expect(await count(name)).toBe(1);
    await context.close();
  });

  test("回应丢了、改了内容再提交：先回查，不会订出第二条", async ({ browser }) => {
    const { context, page } = await guestPhone(browser);
    const name = `E2E edit ${Date.now() % 1_000_000}`;
    const confirm = await fill(page, name, 7);
    await lose(page, POSTS, "abort");
    await confirm.click();
    await expect(offlineNotice(page)).toBeVisible();
    await page.unroute(POSTS);
    await nameBox(page).fill(`${name} again`);
    await confirm.click();
    await expect(page.getByText(b("alreadyBooked"), { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/book\/r\//);
    expect([await count(name), await count(`${name} again`)]).toEqual([1, 0]);
    await context.close();
  });

  test("断网时点确认、改内容再点都不发出订座；恢复后连点两下只订一条", async ({ browser }) => {
    const { context, page } = await guestPhone(browser);
    const name = `E2E offline ${Date.now() % 1_000_000}`;
    const confirm = await fill(page, name, 8);
    await context.setOffline(true);
    await confirm.click();
    await expect(offlineNotice(page)).toBeVisible();
    await nameBox(page).fill(`${name} b`);
    await confirm.click(); // 上一次结果不明、内容又变了：回查问不到就不提交
    await expect(offlineNotice(page)).toBeVisible();
    await context.setOffline(false);
    let posts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/reservations")) posts++;
    });
    await confirm.dblclick();
    await expect(page).toHaveURL(/\/book\/r\//);
    expect([posts, await count(name), await count(`${name} b`)]).toEqual([1, 0, 1]);
    await context.close();
  });

  test("确认页改时间、取消时回应丢了：再点一次就好，只改一次", async ({ browser }) => {
    const { context, page } = await guestPhone(browser);
    const m = (key: string) => msg("en", `Booking.manage.${key}`);
    const name = `E2E manage ${Date.now() % 1_000_000}`;
    await (await fill(page, name, 9)).click();
    await expect(page).toHaveURL(/\/book\/r\//);
    const row = async () => (await query<{ status: string; guest_changes: number }>("select status, guest_changes from reservations where guest_name = $1", [name]))[0]!;

    await button(page, m("change")).click();
    await timeButtons(page).nth(11).click();
    const move = page.getByRole("button", { name: new RegExp(`^${m("changeTo").split("{")[0]}`) });
    await lose(page, "**/api/book/r/*/time", "abort");
    await move.click();
    await expect(page.getByText(m("failedTitle"), { exact: true })).toBeVisible();
    await page.unroute("**/api/book/r/*/time");
    await move.click();
    await expect(page.getByRole("status").filter({ hasText: m("changedSave") })).toBeVisible();
    expect(await row()).toMatchObject({ status: "confirmed", guest_changes: 1 });

    await button(page, m("cancel")).click();
    await lose(page, "**/api/book/r/*/cancel", "abort");
    await button(page, m("cancelConfirm")).click();
    await expect(page.getByText(m("failedTitle"), { exact: true })).toBeVisible();
    await page.unroute("**/api/book/r/*/cancel");
    await button(page, m("cancelConfirm")).click();
    await expect(page.getByRole("heading", { name: b("success.title.cancelled") })).toBeVisible();
    expect(await row()).toMatchObject({ status: "cancelled" });
    await context.close();
  });
});

test.describe("门店时区", () => {
  test.use({ storageState: authFile("admin"), viewport: { width: 1180, height: 820 } });
  const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

  test("桌态卡片、客人的已点、改小容量的报错都按门店时区显示钟点", async ({ page, browser }) => {
    // 查塔姆群岛（UTC+12:45 / +13:45）：和默认的新加坡时区一定对不上。
    const zone = "Pacific/Chatham";
    const at = (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: zone, ...options }).format(d);
    const clock = (d: Date) => at(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const time = (d: Date) => at(d, { hour: "numeric", minute: "2-digit" });
    const race = raceBranchId();
    const [{ timezone } = { timezone: "" }] = await query<{ timezone: string }>("select timezone from branches where id = $1", [race]);
    await query("update branches set timezone = $2 where id = $1", [race, zone]);
    const guest = await guestPhone(browser);
    const name = `E2E zone ${Date.now() % 100000}`;
    try {
      await openTable(page, race, "R1");
      await guest.page.goto(`/t/${await qrTokenOf(race, "R1")}`);
      await guest.page.getByRole("button", { name: t("Guest.add", { name: "Barley Water" }), exact: true }).click();
      await guest.page.getByRole("button", { name: t("Guest.viewCart") }).click();
      await guest.page.getByRole("button", { name: t("Guest.send") }).click();
      await guest.page.getByRole("button", { name: t("Guest.seeOrdered") }).click();
      const [order] = await query<{ created_at: Date }>(
        "select b.created_at from order_batches b join table_sessions s on s.id = b.session_id join dining_tables d on d.id = s.table_id where d.branch_id = $1 and s.status = 'open'",
        [race],
      );
      await expect(guest.page.getByRole("dialog").getByText(time(order!.created_at), { exact: true })).toBeVisible();
      await resetTable(page, race, "R1");

      await page.goto(`/branch/${race}/reservations`);
      await page.getByRole("button", { name: t("Reservations.views.timeline"), exact: true }).click();
      await page.locator("[data-table] [data-gap]").first().click();
      const sheet = page.getByRole("dialog");
      await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
      await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill(phone());
      await sheet.locator('button[type="submit"]:not([disabled])').click();
      await expect(page.locator("[data-booking]").filter({ hasText: name })).toBeVisible();
      const [booking] = await query<{ start_at: Date }>("select start_at from reservations where guest_name = $1", [name]);

      await page.goto(`/branch/${race}`);
      await expect(page.getByRole("article", { name: /^R1, / })).toContainText(clock(booking!.start_at));

      await page.goto(`/branch/${race}/settings/tables`);
      await page.getByRole("button", { name: /(^|[^A-Za-z0-9])R1(?![0-9])/ }).first().click();
      await page.getByLabel(t("TablesEditor.capacityMin"), { exact: true }).fill("1");
      await page.getByLabel(t("TablesEditor.capacityMax"), { exact: true }).fill("1");
      await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
      await expect(page.getByText(/larger than the new max/)).toContainText(time(booking!.start_at));
    } finally {
      await query("update reservations set status = 'cancelled' where guest_name = $1", [name]);
      await query("update table_blocks set active = false where source = 'reservation' and ref_id in (select id from reservations where guest_name = $1)", [name]);
      await query("update branches set timezone = $2 where id = $1", [race, timezone]);
      await guest.context.close();
    }
  });
});
