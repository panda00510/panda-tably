import { expect, test, type Page, type Route } from "@playwright/test";
import { qrTokenOf, query, whileLocked } from "./db";
import { ACCOUNTS, authFile } from "./env";
import { guestPhone, loseReplies, openTable, raceBranchId, resetTable, tableCard } from "./helpers";
import { msg, pattern } from "./i18n";

// 食客页在断网和慢网下：购物车不丢、重试不重复下单、慢的时候显示骨架屏。
const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

test.use({ storageState: authFile("admin"), actionTimeout: 15_000 });

const addBarley = (guest: Page) => guest.getByRole("button", { name: t("Guest.add", { name: "Barley Water" }), exact: true });
const viewCart = (guest: Page) => guest.getByRole("button", { name: t("Guest.viewCart") });

const inDatabase = async () =>
  (
    await query<{ cart: number; batches: number; ordered: number }>(
      `select (select coalesce(sum(quantity), 0)::int from cart_lines where session_id = s.id) as cart,
              (select count(*)::int from order_batches where session_id = s.id) as batches,
              (select coalesce(sum(l.quantity), 0)::int from order_lines l join order_batches b on b.id = l.batch_id where b.session_id = s.id) as ordered
         from table_sessions s join dining_tables d on d.id = s.table_id
        where d.branch_id = $1 and s.status = 'open'`,
      [raceBranchId()],
    )
  )[0]!;

test("断网时加菜、发送：说清楚、购物车不丢；恢复后再点只下一单", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);

    await phone.context.setOffline(true);
    await addBarley(guest).click();
    await expect(guest.getByText(t("Guest.notice.network"), { exact: true })).toBeVisible();
    await expect(viewCart(guest)).toBeHidden(); // 乐观显示的那份撤回
    await expect(guest.getByText(t("Guest.offline"), { exact: true })).toBeVisible();

    await phone.context.setOffline(false);
    await addBarley(guest).click();
    await viewCart(guest).click();
    const sheet = guest.getByRole("dialog");
    await expect.poll(async () => (await inDatabase()).cart).toBe(1);

    await phone.context.setOffline(true);
    await sheet.getByRole("button", { name: t("Guest.send") }).click();
    await expect(sheet.getByText(t("Guest.submitError.networkTitle"), { exact: true })).toBeVisible();
    await expect(sheet.getByText("Barley Water", { exact: true })).toBeVisible(); // 购物车还在

    await phone.context.setOffline(false);
    await sheet.getByRole("button", { name: t("Guest.send") }).click();
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
    expect(await inDatabase()).toEqual({ cart: 0, batches: 1, ordered: 1 });
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("服务器办了、回信丢了：自动重试不会多加一份、多下一单", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  let drop = false;
  let dropped = 0;
  try {
    await openTable(staff, raceBranchId(), "R1");
    // 下一个写请求：照常送到服务器，回应扔掉。
    await guest.route("**/api/t/**", async (route) => {
      if (!drop || route.request().method() !== "POST") return route.fallback();
      drop = false;
      dropped++;
      await route.fetch();
      await route.abort("failed");
    });
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);

    drop = true;
    await addBarley(guest).click();
    await viewCart(guest).click();
    const sheet = guest.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: t("Guest.send") })).toBeEnabled(); // 重试完了
    expect(await inDatabase()).toMatchObject({ cart: 1, batches: 0 });

    drop = true;
    await sheet.getByRole("button", { name: t("Guest.send") }).click();
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
    expect(await inDatabase()).toEqual({ cart: 0, batches: 1, ordered: 1 });
    expect(dropped).toBe(2);
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("请求一直没回应：超时后直接再点就行，不用刷新页面", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  let hang = false;
  try {
    await openTable(staff, raceBranchId(), "R1");
    // 打开期间的写请求全扣住不放、也不送到服务器；浏览器到点自己中断。
    await guest.route("**/api/t/**", (route) => {
      if (!hang || route.request().method() !== "POST") return route.fallback();
    });
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);

    hang = true;
    await addBarley(guest).click();
    await expect(guest.getByText(t("Guest.notice.network"), { exact: true })).toBeVisible({ timeout: 40_000 }); // 8 秒超时、重试两次
    await expect(viewCart(guest)).toBeHidden(); // 乐观显示的那份撤回
    hang = false;
    await addBarley(guest).click();
    await expect.poll(async () => (await inDatabase()).cart).toBe(1);

    // 下单也一样：第一次扣住，浏览器中断后自动重试送到；连点不会多发一单。
    await viewCart(guest).click();
    let held = 0;
    await guest.route("**/api/t/*/submit", (route) => {
      if (held++ > 0) return route.fallback();
    });
    await guest.getByRole("dialog").getByRole("button", { name: t("Guest.send") }).dblclick();
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible({ timeout: 20_000 });
    expect(await inDatabase()).toEqual({ cart: 0, batches: 1, ordered: 1 });
    expect(held).toBe(2);
  } finally {
    await guest.unrouteAll({ behavior: "ignoreErrors" });
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("下单的回信丢了、马上刷新页面：只下了一单", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  try {
    await openTable(staff, raceBranchId(), "R1");
    const net = await loseReplies(guest, "**/api/t/**");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await addBarley(guest).click();
    await viewCart(guest).click();
    const send = guest.getByRole("dialog").getByRole("button", { name: t("Guest.send") });
    await expect(send).toBeEnabled();
    net.on = true;
    await send.click();
    await expect.poll(async () => (await inDatabase()).batches).toBe(1);
    await guest.reload();
    net.on = false;
    await expect(guest.getByRole("button", { name: t("Guest.viewOrdered") })).toBeVisible(); // 看得到已经下的那单
    await expect(viewCart(guest)).toBeHidden(); // 购物车是空的，没有可再发的东西
    expect(await inDatabase()).toEqual({ cart: 0, batches: 1, ordered: 1 });
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("换了一拨客人后，上一拨的手机刷新：先确认是新的一桌，才看得到、点得了（D46）", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  const heading = guest.getByRole("heading", { name: t("Guest.newVisit.title"), exact: true });
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await expect(addBarley(guest)).toBeVisible();
    await guest.reload(); // 同一拨客人：直接进，不多一步
    await expect(addBarley(guest)).toBeVisible();
    await resetTable(staff, raceBranchId(), "R1");
    await openTable(staff, raceBranchId(), "R1");
    await guest.reload(); // iOS Safari 切回被回收的标签页就是这样
    await expect(heading).toBeVisible();
    await expect(addBarley(guest)).toBeHidden();
    await guest.getByRole("button", { name: t("Guest.newVisit.enter"), exact: true }).click();
    await expect(addBarley(guest)).toBeVisible();
    await guest.reload();
    await expect(addBarley(guest)).toBeVisible(); // 确认过就不再问
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("页面开着时菜品加了必选项：提示「请重新选择」后真的能选到", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  const [before] = await query<{ groups: unknown }>(`select option_groups as groups from menu_items where name->>'en' = 'Barley Water'`);
  const setGroups = (groups: unknown) => query(`update menu_items set option_groups = $1::jsonb where name->>'en' = 'Barley Water'`, [JSON.stringify(groups)]);
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await expect(addBarley(guest)).toBeVisible();
    await setGroups([{ id: "temp", name: { en: "Temperature" }, minSelect: 1, maxSelect: 1, options: [{ id: "iced", name: { en: "Iced" }, priceDeltaCents: 0 }] }]);
    await addBarley(guest).click();
    await expect(guest.getByText(t("Guest.notice.bad_options"), { exact: true })).toBeVisible();
    await expect(async () => {
      await addBarley(guest).click({ timeout: 1_000 });
      await expect(guest.getByRole("dialog").getByText("Temperature", { exact: true })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
  } finally {
    await setGroups(before!.groups);
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("看着购物车时菜价改了：先提醒、不下单；确认新价后才下单（D39）", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  const setPrice = (cents: number | null) =>
    query(
      `insert into branch_menu_items (branch_id, item_id, price_override_cents) select $1, id, $2 from menu_items where name->>'en' = 'Barley Water'
       on conflict (branch_id, item_id) do update set price_override_cents = $2`,
      [raceBranchId(), cents],
    );
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await addBarley(guest).click();
    await viewCart(guest).click();
    const sheet = guest.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: t("Guest.send") })).toBeEnabled();

    await setPrice(480);
    await expect(sheet.getByText("$4.80 × 1", { exact: true })).toBeVisible(); // 自动刷新已经悄悄换成新价
    await sheet.getByRole("button", { name: t("Guest.send") }).click();
    await expect(sheet.getByRole("alert")).toContainText(t("Guest.cartRepriced.title"));
    await expect(sheet.getByText(t("Guest.wasPrice", { price: "$2.50" }), { exact: true })).toBeVisible();
    expect(await inDatabase()).toEqual({ cart: 1, batches: 0, ordered: 0 });

    await sheet.getByRole("button", { name: t("Guest.sendNewPrice"), exact: true }).click();
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq: 1 }) })).toBeVisible();
    expect(await inDatabase()).toEqual({ cart: 0, batches: 1, ordered: 1 });
  } finally {
    await setPrice(null);
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("客人先扫码、员工后开台：菜单自己出现，不用重新扫码", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  try {
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await expect(guest.getByRole("heading", { name: t("Guest.notSeated.not_open.title") })).toBeVisible();
    await openTable(staff, raceBranchId(), "R1");
    await expect(addBarley(guest)).toBeVisible();
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("响应慢的时候先出骨架屏（订座页、点单页）", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  const skeleton = guest.locator('[data-slot="skeleton"]').first();
  try {
    await openTable(staff, raceBranchId(), "R1");
    const url = `/t/${await qrTokenOf(raceBranchId(), "R1")}`;

    // 锁住表 = 数据库迟迟不回。
    await whileLocked("menu_items", async () => {
      await guest.goto(url, { waitUntil: "commit" });
      await expect(skeleton).toBeVisible();
      await expect(addBarley(guest)).toHaveCount(0);
    });
    await expect(addBarley(guest)).toBeVisible();

    await whileLocked("reservations", async () => {
      await guest.goto("/book/e2e-race", { waitUntil: "commit" });
      await expect(skeleton).toBeVisible();
    });
    await expect(guest.getByRole("group", { name: t("Booking.time"), exact: true })).toBeVisible();
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

// ---------- 员工的开台和结账（M13） ----------

/** R1 最近一拨客人：开了几个会话、付过几张账单。 */
const staffSide = async () =>
  (
    await query<{ live: number; status: string; paid: number }>(
      `select (select count(*)::int from table_sessions x where x.table_id = s.table_id and x.status <> 'cleared') as live, s.status,
              (select count(*)::int from bills where session_id = s.id and status = 'paid') as paid
         from table_sessions s join dining_tables d on d.id = s.table_id
        where d.branch_id = $1 order by s.id desc limit 1`,
      [raceBranchId()],
    )
  )[0]!;

/** 这个地址的下一个请求：照常送到服务器，回应扔掉。返回扔掉了几个。 */
async function loseNextReply(page: Page, url: string) {
  const lost = { n: 0 };
  await page.route(url, async (route: Route) => {
    if (lost.n > 0) return route.fallback();
    lost.n++;
    await route.fetch();
    await route.abort("failed");
  });
  return lost;
}

/** R1 开台、代点一份，停在结账面板的「仍然付款」上（菜还没出）。 */
async function readyToPay(staff: Page) {
  await openTable(staff, raceBranchId(), "R1");
  const panel = staff.getByRole("dialog");
  const inPanel = (name: string) => panel.getByRole("button", { name, exact: true });
  await staff.getByRole("button", { name: t("FloorBoard.details", { code: "R1" }), exact: true }).click();
  await inPanel(t("FloorBoard.addDishes")).click();
  await panel.getByRole("button", { name: /^Barley Water / }).click();
  await panel.getByRole("button", { name: t("Guest.send") }).click();
  await expect(panel.getByText(t("TableOrders.byStaff"), { exact: true })).toBeVisible();
  await staff.keyboard.press("Escape");
  await tableCard(staff, "R1", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
  await panel.getByRole("radio", { name: t("Billing.methods.cash") }).click();
  await panel.getByRole("button", { name: /^Mark paid/ }).click();
  const pay = panel.getByRole("button", { name: /^Pay .* and close anyway$/ });
  await expect(pay).toBeEnabled();
  return pay;
}

const paidToast = (staff: Page) => staff.getByText(pattern("en", "Billing.paidToast", ["code", "amount"]));

test("开台的回信丢了：自动重发，只开一次，不报「这桌刚被别人开了」", async ({ page: staff }) => {
  try {
    await resetTable(staff, raceBranchId(), "R1");
    const lost = await loseNextReply(staff, "**/api/branch/*/floor/open");
    await openTable(staff, raceBranchId(), "R1");
    await expect.poll(() => lost.n).toBe(1);
    // 重发回来了才能接着点（「结账」在请求期间是禁用的）。
    await expect(tableCard(staff, "R1", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true })).toBeEnabled();
    await expect(staff.getByText(t("FloorBoard.errors.inUseDining", { code: "R1" }))).toBeHidden();
    expect(await staffSide()).toEqual({ live: 1, status: "open", paid: 0 });
  } finally {
    await staff.unrouteAll({ behavior: "ignoreErrors" });
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("结账的回信丢了：自动重发，只记一次账", async ({ page: staff }) => {
  try {
    const pay = await readyToPay(staff);
    const lost = await loseNextReply(staff, "**/api/branch/*/floor/pay");
    await pay.click();
    await expect(paidToast(staff)).toBeVisible();
    expect(lost.n).toBe(1);
    expect(await staffSide()).toEqual({ live: 1, status: "closed", paid: 1 });
  } finally {
    await staff.unrouteAll({ behavior: "ignoreErrors" });
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("结账请求一直没回应：超时后直接再点就行，不用刷新页面，只记一次账", async ({ page: staff }) => {
  try {
    const pay = await readyToPay(staff);
    let hang = true;
    // 扣住不放、也不送到服务器；浏览器到点自己中断。
    await staff.route("**/api/branch/*/floor/pay", (route) => {
      if (!hang) return route.fallback();
    });
    await pay.click();
    await expect(staff.getByText(t("Billing.failed"))).toBeVisible({ timeout: 40_000 }); // 8 秒超时、重发两次
    expect(await staffSide()).toEqual({ live: 1, status: "open", paid: 0 });
    hang = false;
    await pay.click();
    await expect(paidToast(staff)).toBeVisible();
    expect(await staffSide()).toEqual({ live: 1, status: "closed", paid: 1 });
  } finally {
    await staff.unrouteAll({ behavior: "ignoreErrors" });
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("登录过期时开账单、开台：提示重新登录，不重发", async ({ page: staff, context }) => {
  const cookies = await context.cookies();
  let sent = 0;
  staff.on("request", (r) => void (r.method() === "POST" && r.url().includes("/floor/") && sent++));
  try {
    await openTable(staff, raceBranchId(), "R1");
    sent = 0;
    await context.clearCookies();
    await tableCard(staff, "R1", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
    await expect(staff.getByRole("dialog").getByText(t("SessionExpired.body"))).toBeVisible();
    // 只说登录过期，不能同时报「加载失败，检查网络」。当场数，toHaveCount(0) 会等它消失。
    expect(await staff.getByRole("dialog").getByText(t("Billing.errors.failed")).count()).toBe(0);
    expect(sent).toBe(1);

    await context.addCookies(cookies);
    await resetTable(staff, raceBranchId(), "R1");
    sent = 0;
    await context.clearCookies();
    await tableCard(staff, "R1", "free").getByRole("button", { name: t("FloorBoard.open"), exact: true }).click();
    await staff.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).click();
    await expect(staff.getByText(t("SessionExpired.body")).first()).toBeVisible();
    await expect(tableCard(staff, "R1", "free")).toBeVisible(); // 没开成，退回空桌
    expect(sent).toBe(1);
  } finally {
    await context.addCookies(cookies);
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("登录过期后点按钮：server action 跳登录页、登录后回到原页；出单页说的是登录过期而不是网络", async ({ page: staff, context, browser }) => {
  const cookies = await context.cookies();
  const phone = await guestPhone(browser);
  const guest = phone.page;
  try {
    // 出单页（接口）
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await addBarley(guest).click();
    await viewCart(guest).click();
    await guest.getByRole("dialog").getByRole("button", { name: t("Guest.send") }).click();
    await expect.poll(async () => (await inDatabase()).batches).toBe(1);
    await staff.goto(`/branch/${raceBranchId()}/kitchen`);
    const serve = staff.getByRole("button", { name: t("Kitchen.markServed"), exact: true });
    await expect(serve).toBeVisible();
    await context.clearCookies();
    await serve.click();
    await expect(staff.locator("[data-sonner-toast]").filter({ hasText: t("SessionExpired.body") })).toBeVisible();
    await expect(staff.getByText(t("Kitchen.failed", { code: "R1" }))).toHaveCount(0);

    // 本店菜单的开关（server action）
    const menu = `/branch/${raceBranchId()}/menu`;
    await context.addCookies(cookies);
    await staff.goto(menu);
    await context.clearCookies();
    await staff.getByRole("switch").first().click();
    await expect(staff).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(menu)}$`));
    await staff.getByLabel(t("Auth.email"), { exact: true }).fill(ACCOUNTS.admin.email);
    await staff.getByLabel(t("Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
    await staff.getByRole("button", { name: t("Auth.submit"), exact: true }).click();
    await expect(staff).toHaveURL(new RegExp(`${menu}$`));
  } finally {
    await phone.context.close();
    await context.clearCookies();
    await context.addCookies(cookies);
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test.describe("没权限", () => {
  // 自己登录一次：退出会删掉这条会话，不能拿别的用例共用的登录态去退。
  test.use({ storageState: { cookies: [], origins: [] } });

  // proxy 改写到 /forbidden 的页面上点「换账号」也是 server action。
  test("没权限的页面上「换账号」能退出", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(t("Auth.email"), { exact: true }).fill(ACCOUNTS["manager-en"].email);
    await page.getByLabel(t("Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
    await page.getByRole("button", { name: t("Auth.submit"), exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto("/hq");
    await page.getByRole("button", { name: t("Forbidden.switch"), exact: true }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel(t("Auth.email"), { exact: true })).toBeVisible();
  });
});
