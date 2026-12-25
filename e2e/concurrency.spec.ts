import { expect, test, type Locator, type Page } from "@playwright/test";
import { qrTokenOf, query } from "./db";
import { authFile, BASE_URL } from "./env";
import { guestPhone, openTable, raceBranchId, randomPhone, resetTable, tableCard, timeButtons } from "./helpers";
import { msg, pattern } from "./i18n";

// 两个独立浏览器同时动手：每种情况只能有一个合理结果，没抢到的一方看得到说明。
// 门店 e2e-race 只有一张桌 R1。
const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
const starts = (key: string) => new RegExp(t(key, { amount: "\u0000" }).split("\u0000")[0]!.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

// actionTimeout：点不动时报出是哪一步，而不是等整个用例超时。
test.use({ storageState: authFile("admin"), actionTimeout: 15_000 });

/** 这张桌当前会话下单了几批、几份菜、账单状态。 */
const tableState = async () =>
  (
    await query<{ status: string; batches: number; dishes: number; paid: number | null }>(
      `select s.status,
              (select count(*)::int from order_batches b where b.session_id = s.id) as batches,
              (select coalesce(sum(l.quantity), 0)::int from order_lines l join order_batches b on b.id = l.batch_id where b.session_id = s.id) as dishes,
              (select total_cents from bills where session_id = s.id and status = 'paid') as paid
         from table_sessions s join dining_tables d on d.id = s.table_id
        where d.branch_id = $1 order by s.id desc limit 1`,
      [raceBranchId()],
    )
  )[0]!;

const addBarley = (guest: Page) => guest.getByRole("button", { name: t("Guest.add", { name: "Barley Water" }), exact: true });
const viewCart = (guest: Page) => guest.getByRole("button", { name: t("Guest.viewCart") });
const send = (guest: Page) => guest.getByRole("dialog").getByRole("button", { name: t("Guest.send") });
const sent = (guest: Page, seq: number) => guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq }) });

test("两位客人同时订最后一张桌：一位订到，另一位看到「刚被订走」和附近时间", async ({ browser }) => {
  const phones = await Promise.all([guestPhone(browser), guestPhone(browser)]);
  const run = `E2E race ${Date.now() % 1_000_000}`;
  try {
    for (const [i, { page }] of phones.entries()) {
      await page.goto("/book/e2e-race");
      await page.getByRole("button", { name: new RegExp(`^${t("Booking.tomorrow")}`) }).click();
      await timeButtons(page).nth(10).click();
      await page.getByLabel(t("Booking.name"), { exact: true }).fill(`${run} ${i}`);
      await page.getByLabel(t("Booking.phone"), { exact: true }).fill(randomPhone());
    }
    await Promise.all(phones.map(({ page }) => page.getByRole("button", { name: t("Booking.confirm"), exact: true }).click()));
    const results = await Promise.all(
      phones.map(async ({ page }) => {
        const taken = page.getByText(t("Booking.alerts.takenTitle"), { exact: true });
        await expect(taken.or(page.getByRole("heading", { name: t("Booking.success.title.confirmed") }))).toBeVisible();
        return (await taken.isVisible()) ? "taken" : "booked";
      }),
    );
    expect(results.sort()).toEqual(["booked", "taken"]);
    const loser = phones[phones[0]!.page.url().includes("/book/r/") ? 1 : 0]!.page;
    await expect(loser.getByText(t("Booking.alerts.takenBody"), { exact: true })).toBeVisible();
    const [row] = await query<{ n: number }>(
      "select count(*)::int as n from reservations where branch_id = $1 and guest_name like $2",
      [raceBranchId(), `${run} %`],
    );
    expect(row!.n).toBe(1);
  } finally {
    await Promise.all(phones.map((p) => p.context.close()));
  }
});

test("同桌两台手机同时加菜、同时发送：两份都在、只下一单", async ({ page: staff, browser }) => {
  const phones = await Promise.all([guestPhone(browser), guestPhone(browser)]);
  const [a, b] = phones.map((p) => p.page) as [Page, Page];
  try {
    await openTable(staff, raceBranchId(), "R1");
    const url = `${BASE_URL}/t/${await qrTokenOf(raceBranchId(), "R1")}`;
    await Promise.all([a.goto(url), b.goto(url)]);
    await Promise.all([addBarley(a).click(), addBarley(b).click()]);
    // 两边都同步到 2 份（轮询 4 秒一次）
    for (const guest of [a, b]) {
      await viewCart(guest).click();
      await expect(guest.getByRole("dialog").getByRole("tab", { name: new RegExp(`${t("Guest.cartTab")}\\s*2`) })).toBeVisible();
    }
    // 先等两边的弹层动画停稳（trial 只做可点性检查），两下点击才能真正同时发出去。
    await Promise.all([send(a).click({ trial: true }), send(b).click({ trial: true })]);
    await Promise.all([send(a).click(), send(b).click()]);

    const outcome = async (guest: Page) => {
      const won = sent(guest, 1);
      const lost = guest.getByRole("dialog").getByText(new RegExp(`${t("Guest.stale.title")}|${t("Guest.emptied.title")}`));
      await expect(won.or(lost)).toBeVisible();
      return (await won.isVisible()) ? "sent" : "told";
    };
    expect((await Promise.all([outcome(a), outcome(b)])).sort()).toEqual(["sent", "told"]);
    expect(await tableState()).toMatchObject({ batches: 1, dishes: 2 });
  } finally {
    await Promise.all(phones.map((p) => p.context.close()));
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("两位员工同时安排同一组候位入座：一次成功，另一位被告知已处理", async ({ page: first, browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authFile("admin") });
  const second = await context.newPage();
  const name = `E2E two staff ${Date.now() % 100000}`;
  try {
    const waitlist = async (page: Page) => {
      await page.goto(`/branch/${raceBranchId()}/reservations`);
      await page.getByRole("button", { name: new RegExp(`^${t("Reservations.views.waitlist")}`) }).click();
    };
    await waitlist(first);
    await first.getByRole("button", { name: t("Waitlist.add"), exact: true }).first().click();
    await first.getByRole("dialog").getByLabel(t("Waitlist.name"), { exact: true }).fill(name);
    await first.getByRole("dialog").getByRole("button", { name: t("Waitlist.submit"), exact: true }).click();
    await waitlist(second);

    const seat = (page: Page) => page.getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: t("Waitlist.seatAt", { code: "R1" }), exact: true });
    await expect(seat(first)).toBeVisible();
    await expect(seat(second)).toBeVisible();
    await Promise.all([seat(first).click(), seat(second).click()]);

    const outcome = async (page: Page) => {
      const won = page.getByText(t("Waitlist.toasts.seated", { name, code: "R1" }));
      const lost = page.getByText(t("Waitlist.errors.bad_state"), { exact: true });
      await expect(won.or(lost)).toBeVisible();
      return (await won.isVisible()) ? "seated" : "told";
    };
    expect((await Promise.all([outcome(first), outcome(second)])).sort()).toEqual(["seated", "told"]);
    const [row] = await query<{ n: number }>(
      "select count(*)::int as n from table_sessions s join dining_tables d on d.id = s.table_id where d.branch_id = $1 and s.status = 'open'",
      [raceBranchId()],
    );
    expect(row!.n).toBe(1);
  } finally {
    await context.close();
    await resetTable(first, raceBranchId(), "R1");
  }
});

test("员工收款的同时手机又发一单：要么账单更新后重收，要么手机看到已结束，绝不漏收", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await addBarley(guest).click();
    await viewCart(guest).click();
    await send(guest).click();
    await expect(sent(guest, 1)).toBeVisible();
    await guest.keyboard.press("Escape");
    await addBarley(guest).click();
    await viewCart(guest).click();
    await expect(send(guest)).toBeEnabled();

    await staff.goto(`/branch/${raceBranchId()}`);
    await tableCard(staff, "R1", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
    const bill = staff.getByRole("dialog");
    await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
    await bill.getByRole("button", { name: starts("Billing.markPaid") }).click();
    const pay = bill.getByRole("button", { name: starts("Billing.payAnyway") }); // 有菜没上，要再确认一次
    await expect(pay).toBeVisible();
    await Promise.all([pay.click(), send(guest).click()]);

    const paid = staff.getByText(pattern("en", "Billing.paidToast", ["code", "amount"]));
    const stale = bill.getByText(starts("Billing.stale"));
    await expect(paid.or(stale)).toBeVisible();
    if (await paid.isVisible()) {
      // 先收了钱：第二单没进厨房，手机看到这一餐已经结束
      await expect(guest.getByRole("heading", { name: t("Guest.ended.title") })).toBeVisible();
      expect(await tableState()).toMatchObject({ status: "closed", batches: 1, dishes: 1 });
    } else {
      // 先进了厨房：员工看到总额变了，还没收款
      await expect(sent(guest, 2)).toBeVisible();
      expect(await tableState()).toMatchObject({ status: "open", batches: 2, dishes: 2, paid: null });
    }
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

test("付款途中关掉账单面板：收没收成都有提示", async ({ page: staff, browser }) => {
  const phone = await guestPhone(browser);
  const guest = phone.page;
  // 扣住员工的下一个付款请求，等面板关掉了再放行。
  let hold: Promise<void> | undefined;
  await staff.route("**/api/branch/*/floor/pay", async (route) => {
    const wait = hold;
    hold = undefined;
    await wait;
    await route.fallback();
  });
  try {
    await openTable(staff, raceBranchId(), "R1");
    await guest.goto(`/t/${await qrTokenOf(raceBranchId(), "R1")}`);
    await addBarley(guest).click();
    await viewCart(guest).click();
    await send(guest).click();
    await expect(sent(guest, 1)).toBeVisible();

    const bill = staff.getByRole("dialog");
    /** 打开账单、选现金，停在「点了就付款」的按钮上；返回「点下去 → 马上关面板 → 放行」。 */
    const payThenClose = async (name: RegExp, before?: RegExp) => {
      await tableCard(staff, "R1", "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
      await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
      if (before) await bill.getByRole("button", { name: before }).click();
      await expect(bill.getByRole("button", { name })).toBeEnabled();
      let release = () => {};
      hold = new Promise<void>((resolve) => (release = resolve));
      await bill.getByRole("button", { name }).click();
      await staff.keyboard.press("Escape");
      await expect(bill).toBeHidden();
      release();
    };

    // 菜还没出，服务端不收款：面板已经关了，要靠提示告诉员工。
    await payThenClose(starts("Billing.markPaid"));
    await expect(staff.getByText(t("Billing.notPaidToast", { code: "R1" }))).toBeVisible();
    expect(await tableState()).toMatchObject({ status: "open", paid: null });

    // 「仍然付款」途中关掉：钱收成了也要说一声。
    await payThenClose(starts("Billing.payAnyway"), starts("Billing.markPaid"));
    await expect(staff.getByText(pattern("en", "Billing.paidToast", ["code", "amount"]))).toBeVisible();
    await expect.poll(async () => (await tableState()).status).toBe("closed");
  } finally {
    await phone.context.close();
    await resetTable(staff, raceBranchId(), "R1");
  }
});

// 两台员工平板：一台开着面板不动，另一台把同一张桌结账、清台、给下一拨客人开台。
const liveSession = async () =>
  (await query<{ id: number }>("select s.id from table_sessions s join dining_tables d on d.id = s.table_id where d.branch_id = $1 and d.code = 'R1' and s.status = 'open'", [raceBranchId()]))[0]?.id ?? 0;
const barley = (panel: Locator) => panel.getByRole("button", { name: /^Barley Water / });

/** 打开 R1 的桌台面板，点进其中一项。 */
async function onR1(page: Page, action: "addDishes" | "bill") {
  await page.goto(`/branch/${raceBranchId()}`);
  await page.getByRole("button", { name: t("FloorBoard.details", { code: "R1" }), exact: true }).click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: t(`FloorBoard.${action}`), exact: true }).click();
  return panel;
}

/** 开台并代点一份，这样账单不是 $0。 */
async function openWithBarley(page: Page) {
  await openTable(page, raceBranchId(), "R1");
  const panel = await onR1(page, "addDishes");
  await barley(panel).click();
  await panel.getByRole("button", { name: t("Guest.send") }).click();
  await expect(panel.getByText(t("TableOrders.byStaff"), { exact: true })).toBeVisible();
}

/** 收款（菜还没出，要确认一次）。 */
async function pay(page: Page, method: "cash" | "card") {
  const panel = page.getByRole("dialog");
  await panel.getByRole("radio", { name: t(`Billing.methods.${method}`) }).click();
  await panel.getByRole("button", { name: starts("Billing.markPaid") }).click();
  await panel.getByRole("button", { name: starts("Billing.payAnyway") }).click();
}

test("另一台翻了台：开着的结账面板和代点面板关掉，不会落到下一拨客人头上", async ({ page: billing, context }) => {
  const [adding, other] = [await context.newPage(), await context.newPage()];
  try {
    await openWithBarley(billing);
    const bill = await onR1(billing, "bill");
    await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
    const picker = await onR1(adding, "addDishes");
    await barley(picker).click(); // 挑好了还没发

    await onR1(other, "bill");
    await pay(other, "card");
    await tableCard(other, "R1", "cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).click();
    await expect(tableCard(other, "R1", "free")).toBeVisible();
    await openTable(other, raceBranchId(), "R1");
    const next = await liveSession();

    for (const page of [billing, adding]) {
      await page.bringToFront(); // 切回来立即轮询一次
      await expect(page.getByText(t("FloorBoard.partyChanged", { code: "R1" }))).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    const [row] = await query<{ n: number }>("select count(*)::int as n from order_batches where session_id = $1", [next]);
    expect(row!.n).toBe(0);
  } finally {
    await adding.close();
    await resetTable(other, raceBranchId(), "R1");
  }
});

test("同事已经收过现金：另一台选刷卡再点，提示实际记的是现金", async ({ page: first, context }) => {
  const second = await context.newPage();
  try {
    await openWithBarley(first);
    const sessionId = await liveSession();
    await (await onR1(second, "bill")).getByRole("radio", { name: t("Billing.methods.card") }).click();
    await onR1(first, "bill");
    await pay(first, "cash");
    await expect(tableCard(first, "R1", "cleaning")).toBeVisible();

    await second.bringToFront();
    // 已经收过款：点一下就直接告知，不再问「菜还没出，仍然付款」。
    await second.getByRole("dialog").getByRole("button", { name: starts("Billing.markPaid") }).click();
    await expect(second.getByText(pattern("en", "Billing.alreadyPaidToast", ["code", "amount", "method"]))).toContainText(t("Billing.methods.cash"));
    const [row] = await query<{ payment_method: string }>("select payment_method from bills where session_id = $1", [sessionId]);
    expect(row!.payment_method).toBe("cash");
  } finally {
    await second.close();
    await resetTable(first, raceBranchId(), "R1");
  }
});
