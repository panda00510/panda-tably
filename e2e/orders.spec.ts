import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { qrTokenOf, query } from "./db";
import { authFile } from "./env";
import { guestPhone, loseReplies, openTable, raceBranchId, resetTable, tableCard } from "./helpers";
import { localeTag, msg } from "./i18n";

// M8.2（D34–D36）：员工在平板上代客点菜 → 客人和厨房看到 → 退没出的菜（厨房点「知道了」）→ 经理退已出的菜
// → 全退光后不用收款直接关台。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);
const FRIED = "Yangzhou Fried Rice";
const RICE = "Hainanese Chicken Rice";

test.use({ storageState: authFile("manager-en"), locale: localeTag.en, viewport: { width: 1024, height: 768 } });

test("代点、退菜、全退后不收款关台", async ({ page: floor, context, browser }) => {
  await floor.goto(`/branch/${branchId()}`);
  const free = floor.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).first();
  const code = (await free.getAttribute("aria-label"))!.split(",")[0]!;
  await free.getByRole("button", { name: t("FloorBoard.open"), exact: true }).click();
  await floor.getByRole("dialog").getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).click();
  await expect(tableCard(floor, code, "dining")).toBeVisible();

  const phone = await guestPhone(browser);
  const kitchen = await context.newPage();
  try {
    const guest = phone.page;
    await guest.goto(`/t/${await qrTokenOf(branchId(), code)}`);

    // ---------- 代点 ----------
    await floor.getByRole("button", { name: t("FloorBoard.details", { code }), exact: true }).click();
    const panel = floor.getByRole("dialog").first();
    await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
    const fried = panel.getByRole("button", { name: new RegExp(`^${FRIED} `) });
    await fried.click();
    await fried.click();
    await panel.getByRole("button", { name: new RegExp(`^${RICE} `) }).click();
    const sheet = floor.getByRole("dialog", { name: RICE });
    await expect(sheet).toBeVisible();

    // 返回键：弹层一起关掉、留在桌态页；没发出去的挑选还在。
    await floor.goBack();
    await expect(floor.getByRole("dialog")).toHaveCount(0);
    await expect(floor).toHaveURL(new RegExp(`/branch/${branchId()}$`));
    await floor.getByRole("button", { name: t("FloorBoard.details", { code }), exact: true }).click();
    await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
    await expect(panel.getByRole("group", { name: FRIED, exact: true })).toContainText("2");
    await panel.getByRole("button", { name: new RegExp(`^${RICE} `) }).click();
    await sheet.getByText("Roasted", { exact: true }).click();
    await sheet.getByLabel(t("Guest.noteLabel")).fill("no cucumber");
    await sheet.getByRole("button", { name: t("StaffOrder.addToOrder") }).click();
    await expect(sheet).toBeHidden();
    await expectAccessible(floor, "代点面板");
    await panel.getByRole("button", { name: t("Guest.send") }).click();
    await expect(panel.getByText(t("TableOrders.byStaff"), { exact: true })).toBeVisible(); // 发完停在「已点的菜」
    const [row] = await query<{ by_staff: boolean; cart: number }>(
      `select b.placed_by is not null as by_staff, (select count(*)::int from cart_lines c where c.session_id = b.session_id) as cart
       from order_batches b join table_sessions s on s.id = b.session_id join dining_tables d on d.id = s.table_id
       where d.code = $1 and s.branch_id = $2 and s.status = 'open'`,
      [code, branchId()],
    );
    expect(row).toEqual({ by_staff: true, cart: 0 });

    await guest.getByRole("button", { name: t("Guest.viewOrdered") }).click();
    const ordered = guest.getByRole("dialog");
    await expect(ordered.getByText(FRIED)).toBeVisible();

    // ---------- 退一份没出的：厨房和客人都看到 ----------
    await kitchen.goto(`/branch/${branchId()}/kitchen`);
    const ticket = kitchen.getByRole("article").filter({ has: kitchen.getByRole("heading", { name: code, exact: true }) });
    await expect(ticket).toContainText(FRIED);

    await panel.getByRole("button", { name: t("TableOrders.cancelLabel", { name: FRIED }), exact: true }).click();
    const form = panel.getByRole("form", { name: t("TableOrders.cancelLabel", { name: FRIED }) });
    const confirm = form.getByRole("button", { name: t("TableOrders.confirm", { quantity: 1 }), exact: true });
    await expect(confirm).toBeDisabled(); // 没选原因
    await expectAccessible(floor, "退菜表单");
    await form.getByText(t("CancelReason.sold_out"), { exact: true }).click();
    await confirm.click();
    await expect(panel.getByText(`1 cancelled · ${t("CancelReason.sold_out")}`)).toBeVisible();

    const notice = ticket.getByRole("alert");
    await expect(notice).toContainText(t("Kitchen.cancelled", { quantity: 1, name: FRIED }));
    await expect(ordered.getByText("1 cancelled", { exact: true })).toBeVisible();
    await expectAccessible(kitchen, "出单页的退菜提示");
    await expectAccessible(guest, "客人已点的菜");
    await notice.getByRole("button", { name: t("Kitchen.acknowledgeLabel", { name: FRIED }), exact: true }).click();
    await expect(ticket.getByRole("alert")).toHaveCount(0);

    // ---------- 经理退一道已经出了的 ----------
    await ticket.getByRole("button", { name: new RegExp(`^1× ${RICE}.*mark served$`) }).click();
    await expect(panel.getByText(t("TableOrders.served"), { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: t("TableOrders.cancelLabel", { name: RICE }), exact: true }).click();
    const served = panel.getByRole("form", { name: t("TableOrders.cancelLabel", { name: RICE }) });
    await served.getByText(t("CancelReason.dish_problem"), { exact: true }).click();
    await served.getByRole("button", { name: t("TableOrders.confirm", { quantity: 1 }), exact: true }).click();
    await expect(ordered.getByText(t("Guest.lineCancelled"), { exact: true })).toBeVisible();

    // ---------- 全退光：厨房马上被关台也能看到最后这条 ----------
    await panel.getByRole("button", { name: t("TableOrders.cancelLabel", { name: FRIED }), exact: true }).click();
    const last = panel.getByRole("form", { name: t("TableOrders.cancelLabel", { name: FRIED }) });
    await last.getByText(t("CancelReason.changed_mind"), { exact: true }).click();
    await last.getByRole("button", { name: t("TableOrders.confirm", { quantity: 1 }), exact: true }).click();
    await expect(ordered.getByText(t("Guest.status.cancelled"), { exact: true }).first()).toBeVisible();
    await expect(ordered.getByTestId("guest-total")).toHaveText("$0.00");
    // 应收 $0：叫服务员里只有加水和帮忙，不给「买单」。
    await guest.keyboard.press("Escape");
    await expect(ordered).toBeHidden();
    await guest.getByRole("button", { name: t("Guest.service.open"), exact: true }).click();
    const service = guest.getByRole("dialog");
    const call = (kind: "water" | "bill") => service.getByRole("button", { name: t("Guest.service.callLabel", { what: t(`Guest.service.kind.${kind}`) }), exact: true });
    await expect(call("water")).toBeVisible();
    await expect(call("bill")).toHaveCount(0);

    await panel.getByRole("button", { name: t("FloorBoard.back"), exact: true }).click();
    await panel.getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
    await expect(panel.getByText(t("Billing.nothingDue"), { exact: true })).toBeVisible();
    await expect(panel.getByRole("radio")).toHaveCount(0);
    await expectAccessible(floor, "$0 账单");
    await panel.getByRole("button", { name: t("Billing.closeFree"), exact: true }).click();
    await expect(tableCard(floor, code, "cleaning")).toBeVisible();
    const [paid] = await query<{ n: number }>(
      `select count(*)::int as n from bills b join table_sessions s on s.id = b.session_id join dining_tables d on d.id = s.table_id
       where d.code = $1 and s.branch_id = $2 and s.status = 'closed' and b.status = 'paid'`,
      [code, branchId()],
    );
    expect(paid!.n).toBe(0);

    await ticket.getByRole("button", { name: t("Kitchen.acknowledgeLabel", { name: FRIED }), exact: true }).click();
    await expect(ticket).toHaveCount(0);
    await tableCard(floor, code, "cleaning").getByRole("button", { name: t("FloorBoard.clear"), exact: true }).click();
    await expect(tableCard(floor, code, "free")).toBeVisible();
  } finally {
    await phone.context.close();
    await kitchen.close();
  }
});

// 换桌后旧页面说清换到哪桌（D41）；看过未出菜名单后客人又下单，名单作废、重新确认。
test("换桌后客人页显示新桌号；未出菜确认后又下单会重新列出", async ({ page: staff, browser }) => {
  const free = staff.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).first();
  const nextFree = async () => {
    await staff.goto(`/branch/${branchId()}`);
    return (await free.getAttribute("aria-label"))!.split(",")[0]!;
  };
  const from = await nextFree();
  await openTable(staff, branchId(), from);
  const to = await nextFree(); // 下一张空桌，换过去

  const phone = await guestPhone(browser);
  const guest = phone.page;
  const order = async (seq: number) => {
    await guest.getByRole("button", { name: t("Guest.add", { name: "Barley Water" }), exact: true }).click();
    await guest.getByRole("button", { name: t("Guest.viewCart") }).click();
    await guest.getByRole("dialog").getByRole("button", { name: t("Guest.send") }).click();
    await expect(guest.getByRole("status").filter({ hasText: t("Guest.sent.title", { seq }) })).toBeVisible();
    await guest.getByRole("dialog").getByRole("button", { name: t("Guest.close"), exact: true }).click();
  };
  try {
    await guest.goto(`/t/${await qrTokenOf(branchId(), from)}`);
    await order(1);

    await staff.getByRole("button", { name: t("FloorBoard.details", { code: from }), exact: true }).click();
    const panel = staff.getByRole("dialog");
    await panel.getByRole("button", { name: t("FloorBoard.move"), exact: true }).click();
    await panel.getByRole("button", { name: new RegExp(`^${to}(?!\\d)`) }).click();
    await expect(staff.getByText(t("FloorBoard.moved", { from, to }))).toBeVisible();

    const moved = guest.getByRole("heading", { name: t("Guest.moved.title", { code: to }) });
    await expect(moved).toBeVisible(); // 开着的页面：轮询发现
    await guest.reload();
    await expect(moved).toBeVisible(); // 整页刷新旧链接

    await guest.goto(`/t/${await qrTokenOf(branchId(), to)}`);
    await staff.goto(`/branch/${branchId()}`);
    await tableCard(staff, to, "dining").getByRole("button", { name: t("FloorBoard.bill"), exact: true }).click();
    const bill = staff.getByRole("dialog");
    const total = bill.getByTestId("bill-total");
    await bill.getByRole("radio", { name: t("Billing.methods.cash") }).click();
    const first = (await total.textContent())!;
    await bill.getByRole("button", { name: t("Billing.markPaid", { amount: first }), exact: true }).click();
    const payAnyway = bill.getByRole("button", { name: t("Billing.payAnyway", { amount: first }), exact: true });
    await expect(payAnyway).toBeVisible();

    await order(2); // 员工看着名单时客人又下了一单
    await payAnyway.click();
    await expect(total).not.toHaveText(first);
    const second = (await total.textContent())!;
    await expect(bill.getByText(t("Billing.unservedHint"), { exact: true })).toBeHidden();
    await bill.getByRole("button", { name: t("Billing.markPaid", { amount: second }), exact: true }).click(); // 不能直接收款
    await expect(bill.getByText(t("Billing.unservedHint"), { exact: true })).toBeVisible();
    await bill.getByRole("button", { name: t("Billing.payAnyway", { amount: second }), exact: true }).click();
    await expect(tableCard(staff, to, "cleaning")).toBeVisible();
  } finally {
    await phone.context.close();
    await resetTable(staff, branchId(), from);
    await resetTable(staff, branchId(), to);
  }
});

const liveSession = `select s.id from table_sessions s join dining_tables d on d.id = s.table_id where d.branch_id = $1 and d.code = $2 and s.status = 'open'`;

/** 直接往库里下一单：1 份薏米水。 */
async function insertOrder(branch: number, code: string) {
  const [s] = await query<{ id: number }>(liveSession, [branch, code]);
  const [b] = await query<{ id: number }>(
    `insert into order_batches (branch_id, session_id, seq, idempotency_key, subtotal_cents) values ($1, $2, 1, $3, 250) returning id`,
    [branch, s!.id, `e2e-${code}-${s!.id}`],
  );
  await query(
    `insert into order_lines (batch_id, item_id, name, unit_price_cents, quantity, line_total_cents) select $1, id, name, 250, 1, 250 from menu_items where name->>'en' = 'Barley Water'`,
    [b!.id],
  );
}

test("厨房：在「整单已出」上连点两下，只出一桌（下一张票正好顶到手指底下）", async ({ page }) => {
  const codes = (await query<{ code: string }>("select code from dining_tables where branch_id = $1 and is_active order by id limit 2", [branchId()])).map((r) => r.code);
  try {
    for (const code of codes) {
      await openTable(page, branchId(), code);
      await insertOrder(branchId(), code);
    }
    await page.setViewportSize({ width: 375, height: 800 }); // 单列：第二张票正好顶上来
    await page.goto(`/branch/${branchId()}/kitchen`);
    const button = page.getByRole("button", { name: t("Kitchen.markServed"), exact: true });
    await expect(button).toHaveCount(2);
    // 厨房屏平时早就点过了：「点一下启用提示音」那行不在，版面不会再跳。
    await page.getByRole("heading", { name: codes[0]!, exact: true }).click();
    await expect(page.getByText(t("Kitchen.sound.tapToEnable"), { exact: true })).toBeHidden();
    const box = (await button.first().boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
    await page.mouse.click(x, y);
    await page.waitForTimeout(2000);
    const [row] = await query<{ served: number }>(
      `select count(*)::int as served from order_batches where status = 'served' and session_id in (select s.id from table_sessions s where s.branch_id = $1 and s.status = 'open')`,
      [branchId()],
    );
    expect(row!.served).toBe(1);
  } finally {
    for (const code of codes) await resetTable(page, branchId(), code);
  }
});

test("厨房：一次「已出」一直没回应，别的单照常能出，超时后原地再点就行", async ({ page }) => {
  const codes = (await query<{ code: string }>("select code from dining_tables where branch_id = $1 and is_active order by id limit 2", [branchId()])).map((r) => r.code);
  const served = async (code: string) => (await query(`select 1 from order_batches where status = 'served' and session_id in (${liveSession})`, [branchId(), code])).length;
  const markServed = (code: string) =>
    page.getByRole("article").filter({ has: page.getByRole("heading", { name: code, exact: true }) }).getByRole("button", { name: t("Kitchen.markServed"), exact: true });
  try {
    for (const code of codes) {
      await openTable(page, branchId(), code);
      await insertOrder(branchId(), code);
    }
    await page.goto(`/branch/${branchId()}/kitchen`);
    // 第一个写请求扣住不放、也不送到服务器。
    let held = 0;
    await page.route("**/branch/**", (route) => {
      if (route.request().method() !== "POST" || held++ > 0) return route.fallback();
    });
    // 先点靠后的那张：它离开待出后，前一张不挪位置。
    await markServed(codes[1]!).click();
    await markServed(codes[0]!).click();
    await expect.poll(() => served(codes[0]!), { timeout: 5_000 }).toBe(1);

    // 扣住的那个到点中断：提示、票回到待出，不用刷新页面就能再点。
    await expect(page.getByText(t("Kitchen.failed", { code: codes[1]! }))).toBeVisible({ timeout: 15_000 });
    await markServed(codes[1]!).click();
    await expect.poll(() => served(codes[1]!)).toBe(1);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    for (const code of codes) await resetTable(page, branchId(), code);
  }
});

test.describe("只有一张桌的门店（总部账号）", () => {
  test.use({ storageState: authFile("admin") });

  const cups = async () =>
    (
      await query<{ cups: number }>(
        `select coalesce(sum(l.quantity), 0)::int as cups from order_lines l join order_batches b on b.id = l.batch_id where b.session_id in (${liveSession})`,
        [raceBranchId(), "R1"],
      )
    )[0]!.cups;

  test("代点：回信丢了就锁住这份草稿、只能原样重发，刷新页面也一样；拿到结果后再加菜，前面的不会下两遍", async ({ page }) => {
    try {
      await openTable(page, raceBranchId(), "R1");
      const net = await loseReplies(page, "**/branch/**");
      const openPanel = () => page.getByRole("button", { name: t("FloorBoard.details", { code: "R1" }), exact: true }).click();
      await openPanel();
      const panel = page.getByRole("dialog").first();
      await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
      const barley = panel.getByRole("button", { name: /^Barley Water / });
      const send = panel.getByRole("button", { name: t("Guest.send") });
      await barley.click();
      net.on = true;
      await send.click();
      await expect(page.getByText(t("StaffOrder.errors.network"), { exact: true })).toBeVisible();
      net.on = false;
      // 平板横屏上提示不能盖住「返回」（提示滑入要一点时间，等它停稳再量）。
      await page.waitForTimeout(600);
      const back = panel.getByRole("button", { name: t("StaffOrder.back"), exact: true });
      expect(await back.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })).toBe(true);
      await expect(panel.getByText(t("StaffOrder.locked"), { exact: true })).toBeVisible();
      await expect(barley).toBeDisabled();

      // 退出代点再进来，仍然锁着
      const addDishes = panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true });
      await panel.getByRole("button", { name: t("StaffOrder.back"), exact: true }).click();
      await addDishes.click();
      await expect(barley).toBeDisabled();

      // 整页刷新后草稿还在，仍然锁着、还是同一个编号
      await page.reload();
      await openPanel();
      await addDishes.click();
      await expect(barley).toBeDisabled();
      await send.click(); // 原样重发：服务端认得是同一单
      await expect(panel.getByText(t("TableOrders.byStaff"), { exact: true }).first()).toBeVisible();
      expect(await cups()).toBe(1);

      await addDishes.click(); // 客人又要了一杯
      await barley.click();
      await send.click();
      await expect.poll(cups).toBe(2);
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await resetTable(page, raceBranchId(), "R1");
    }
  });

  test("代点：挑好的菜发送前在本店下架了，这一单仍写得出是哪道菜", async ({ page }) => {
    const onMenu = (on: boolean) =>
      query(
        "insert into branch_menu_items (branch_id, item_id, enabled) select $1, id, $2 from menu_items where name ->> 'en' = 'Barley Water' on conflict (branch_id, item_id) do update set enabled = $2",
        [raceBranchId(), on],
      );
    try {
      await openTable(page, raceBranchId(), "R1");
      await page.getByRole("button", { name: t("FloorBoard.details", { code: "R1" }), exact: true }).click();
      const panel = page.getByRole("dialog").first();
      await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
      await panel.getByRole("button", { name: /^Barley Water / }).click();
      await onMenu(false);
      await panel.getByRole("button", { name: t("Guest.send") }).click();
      await expect(panel.getByText(t("StaffOrder.fixBlocked"), { exact: true })).toBeVisible();
      await expect(panel.getByRole("button", { name: /^Barley Water / })).toHaveCount(0); // 菜单已经换成新的
      await expect(panel.getByRole("group", { name: "Barley Water", exact: true })).toBeVisible();
    } finally {
      await onMenu(true);
      await resetTable(page, raceBranchId(), "R1");
    }
  });

  test("代点：请求卡住、连点、断网、登录过期，都只下一单", async ({ page, context }) => {
    try {
      await openTable(page, raceBranchId(), "R1");
      let hold = false;
      await page.route("**/api/branch/*/orders", (route) => {
        if (!hold || route.request().method() !== "POST") return route.fallback();
        hold = false; // 只扣住这一次、不送到服务器：浏览器到点中断，自动重试
      });
      await page.getByRole("button", { name: t("FloorBoard.details", { code: "R1" }), exact: true }).click();
      const panel = page.getByRole("dialog").first();
      const addDishes = panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true });
      const barley = panel.getByRole("button", { name: /^Barley Water / });
      const send = panel.getByRole("button", { name: t("Guest.send") });

      await addDishes.click();
      await barley.click();
      hold = true;
      await send.dblclick();
      await expect(addDishes).toBeVisible({ timeout: 20_000 }); // 下成了，回到「已点的菜」（发送途中按钮叫「发送中」，不能拿「发送」消失来判断）
      expect(await cups()).toBe(1);

      await addDishes.click();
      await barley.click();
      await context.setOffline(true);
      await send.click();
      await expect(page.getByText(t("StaffOrder.errors.network"), { exact: true })).toBeVisible();
      await expect(barley).toBeDisabled();
      await context.setOffline(false);
      await send.click();
      await expect.poll(cups).toBe(2);

      await addDishes.click();
      await barley.click();
      const cookies = await context.cookies();
      await context.clearCookies();
      await send.click();
      await expect(panel.getByRole("alert").filter({ hasText: t("SessionExpired.body") })).toBeVisible();
      expect(await cups()).toBe(2);
      await context.addCookies(cookies);
      await send.click();
      await expect.poll(cups).toBe(3);
    } finally {
      await context.setOffline(false);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await resetTable(page, raceBranchId(), "R1");
    }
  });
});

/** 亮色全规则、暗色再查对比度；不许有 serious / critical。 */
async function expectAccessible(page: Page, where: string) {
  const found: string[] = [];
  await page.mouse.move(0, 0); // 量静止状态；鼠标正好停在按钮上时量到的是悬停色
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important}" });
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    const axe = new AxeBuilder({ page }).exclude("[data-sonner-toaster]");
    if (dark) axe.withRules(["color-contrast"]);
    for (const v of (await axe.analyze()).violations)
      if (v.impact === "serious" || v.impact === "critical") found.push(`${dark ? "dark" : "light"} ${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).join(" | ")}`);
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  expect(found, where).toEqual([]);
}

test("退菜：回应丢了、改了原因再提交，不能按旧的那次报成功", async ({ page: staff }) => {
  await staff.goto(`/branch/${branchId()}`);
  const free = staff.getByRole("article", { name: new RegExp(`, ${t("TableStatus.free")}$`) }).first();
  const code = (await free.getAttribute("aria-label"))!.split(",")[0]!;
  await openTable(staff, branchId(), code);
  try {
    await staff.getByRole("button", { name: t("FloorBoard.details", { code }), exact: true }).click();
    const panel = staff.getByRole("dialog");
    await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
    const fried = panel.getByRole("button", { name: new RegExp(`^${FRIED} `) });
    for (let i = 0; i < 3; i++) await fried.click();
    await panel.getByRole("button", { name: t("Guest.send") }).click();

    await panel.getByRole("button", { name: t("TableOrders.cancelLabel", { name: FRIED }), exact: true }).click();
    const form = panel.getByRole("form", { name: t("TableOrders.cancelLabel", { name: FRIED }) });
    await form.getByText(t("CancelReason.sold_out"), { exact: true }).click();
    await staff.route("**/branch/**", async (route) => {
      if (!route.request().headers()["next-action"]) return route.fallback();
      await route.fetch();
      await route.abort();
    });
    const confirm = form.getByRole("button", { name: t("TableOrders.confirm", { quantity: 1 }), exact: true });
    await confirm.click();
    await expect(staff.getByText(t("TableOrders.errors.network"))).toBeVisible();
    await staff.unroute("**/branch/**");
    await form.getByText(t("CancelReason.changed_mind"), { exact: true }).click();
    await confirm.click();
    await expect(staff.getByText(t("TableOrders.errors.changed"))).toBeVisible();
    // 点掉厨房的退菜提示，免得留给后面的用例（关台后它还会挂 30 分钟）。
    await staff.goto(`/branch/${branchId()}/kitchen`);
    const mine = staff.getByRole("article").filter({ has: staff.getByRole("heading", { name: code, exact: true }) });
    const ack = mine.getByRole("button", { name: t("Kitchen.acknowledgeLabel", { name: FRIED }), exact: true });
    await ack.click();
    await expect(ack).toHaveCount(0);
  } finally {
    await staff.unrouteAll();
    await resetTable(staff, branchId(), code);
  }
});
