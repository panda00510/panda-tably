import { expect, test, type Page } from "@playwright/test";
import { query } from "./db";
import { authFile } from "./env";
import { loseReplies, openTable, raceBranchId, resetTable, tableCard, timeButtons } from "./helpers";
import { msg } from "./i18n";

// 负责人定下的几条规则（TASKS.md M17）。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const t = (key: string) => msg("en", key);
test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });

test.describe("员工电话订座", () => {
  const name = `E2E twice ${Date.now() % 100000}`;
  test.afterEach(async () => {
    await query("delete from table_blocks where source = 'reservation' and ref_id in (select id from reservations where guest_name = $1)", [name]);
    await query("delete from reservations where guest_name = $1", [name]);
  });

  test("回应丢了、关掉面板重开、改了备注再提交：回查到已订上，不订第二条", async ({ page }) => {
    const net = await loseReplies(page, "**/reservations**");
    await page.goto(`/branch/${branchId()}/reservations`);
    await page.getByRole("button", { name: t("Reservations.nextDay"), exact: true }).click();
    const sheet = page.getByRole("dialog");
    const fill = async () => {
      await page.getByRole("button", { name: t("Reservations.newBooking"), exact: true }).first().click();
      await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
      await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill("91230000");
      await sheet.getByRole("button", { name: /^\d{1,2}:\d{2}\s[AP]M$/ }).first().click();
    };
    await fill();
    const submit = sheet.getByRole("button", { name: /^Book \d/ });
    const booked = async () => (await query<{ n: number }>("select count(*)::int as n from reservations where guest_name = $1", [name]))[0]!.n;

    net.on = true;
    await submit.click();
    await expect(page.getByText(t("Reservations.errors.failed"))).toBeVisible();
    net.on = false;
    expect(await booked()).toBe(1); // 服务器其实办成了
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await fill();
    await sheet.getByLabel(t("Reservations.form.note")).fill("window seat");
    await submit.click();
    await expect(page.getByText(/The earlier attempt did go through/)).toBeVisible();
    await expect(sheet).toHaveCount(0);
    expect(await booked()).toBe(1);
  });
});

test.describe("电话订座回查：上一次订的那条后来变了", () => {
  const name = `E2E changed ${Date.now() % 100000}`;
  const mine = `(select id from reservations where guest_name = $1)`;
  const statuses = async () => (await query<{ status: string }>("select status from reservations where guest_name = $1 order by id", [name])).map((r) => r.status);
  test.afterEach(async () => {
    await query(`delete from table_blocks where source = 'reservation' and ref_id in ${mine}`, [name]);
    await query("delete from reservations where guest_name = $1", [name]);
  });

  /** 订一条、回信丢掉，再让「别人」改一下它，然后原样再按一次提交。 */
  async function resendAfter(page: Page, change: string) {
    const net = await loseReplies(page, "**/reservations**");
    await page.goto(`/branch/${branchId()}/reservations`);
    await page.getByRole("button", { name: t("Reservations.nextDay"), exact: true }).click();
    await page.getByRole("button", { name: t("Reservations.newBooking"), exact: true }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel(t("Reservations.form.name"), { exact: true }).fill(name);
    await sheet.getByLabel(t("Reservations.form.phone"), { exact: true }).fill("91230001");
    await sheet.getByRole("button", { name: /^\d{1,2}:\d{2}\s[AP]M$/ }).first().click();
    const submit = sheet.getByRole("button", { name: /^Book \d/ });
    net.on = true;
    await submit.click();
    await expect(page.getByText(t("Reservations.errors.failed"))).toBeVisible();
    net.on = false;
    await query(change, [name]);
    await submit.click();
    return { sheet, submit };
  }

  test("已取消：不说订上了，面板留着，再按一次才订", async ({ page }) => {
    const { sheet, submit } = await resendAfter(page, `with gone as (update reservations set status = 'cancelled' where guest_name = $1 returning id) delete from table_blocks where source = 'reservation' and ref_id in (select id from gone)`);
    await expect(page.getByText(/has since been cancelled/)).toBeVisible();
    expect(await statuses()).toEqual(["cancelled"]);
    await expect(sheet).toBeVisible();
    await submit.click();
    await expect(sheet).toHaveCount(0);
    expect(await statuses()).toEqual(["cancelled", "confirmed"]);
  });

  test("已改期：报现在记的时间，不订第二条", async ({ page }) => {
    const { sheet } = await resendAfter(page, `update reservations set start_at = start_at + interval '1 day', end_at = end_at + interval '1 day' where guest_name = $1`);
    await expect(page.getByText(/The earlier attempt did go through/)).toBeVisible();
    await expect(sheet).toHaveCount(0);
    expect(await statuses()).toEqual(["confirmed"]);
  });
});

test.describe("桌台设置", () => {
  test.afterEach(async () => {
    await query(`delete from dining_tables where area_id in (select id from dining_areas where name->>'en' = 'Overlap')`);
    await query(`delete from dining_areas where name->>'en' = 'Overlap'`);
  });

  test("面板开着时同事改了最多人数，这边只改桌号：两边的改动都在", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Overlap"}', 999) returning id`, [branchId()]);
    await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token, pos_x, pos_y) values (1, $1, $2, 'ZQ1', 1, 4, 'e2e-overlap-token', 0, 0)`, [branchId(), area!.id]);
    await page.goto(`/branch/${branchId()}/settings/tables`);
    await page.getByRole("tab", { name: /^Overlap/ }).click();
    await page.getByRole("button", { name: /(^|[^A-Za-z0-9])ZQ1(?![0-9])/ }).first().click();
    await expect(page.getByLabel(t("TablesEditor.capacityMax"), { exact: true })).toHaveValue("4");

    await query("update dining_tables set capacity_max = 6 where code = 'ZQ1'"); // 「同事」改大了
    await page.getByLabel(t("TablesEditor.code"), { exact: true }).fill("ZQ2");
    await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
    await expect.poll(() => query("select capacity_max from dining_tables where code = 'ZQ2'")).toEqual([{ capacity_max: 6 }]);
  });

  test("保存失败时同事恰好改了这张桌：报错和填好的内容都还在，没动过的格子换成新值", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Overlap"}', 999) returning id`, [branchId()]);
    for (const [code, x] of [["ZQ5", 0], ["ZQ6", 2]] as const)
      await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token, pos_x, pos_y) values (1, $1, $2, $3, 1, 4, $4, $5, 0)`, [branchId(), area!.id, code, `e2e-overlap-${code}`, x]);
    await page.goto(`/branch/${branchId()}/settings/tables`);
    await page.getByRole("tab", { name: /^Overlap/ }).click();
    await page.getByRole("button", { name: /(^|[^A-Za-z0-9])ZQ5(?![0-9])/ }).first().click();
    const code = page.getByLabel(t("TablesEditor.code"), { exact: true });
    const max = page.getByLabel(t("TablesEditor.capacityMax"), { exact: true });
    await code.fill("ZQ6"); // 重名

    await query("update dining_tables set capacity_max = 6 where code = 'ZQ5'"); // 「同事」改大了
    await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
    await expect(max).toHaveValue("6"); // 页面已刷新到同事的改动
    await expect(page.getByText(t("TablesEditor.errors.codeTaken"))).toBeVisible();
    await expect(code).toHaveValue("ZQ6");

    await code.fill("ZQ7");
    await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
    await expect.poll(() => query("select code, capacity_max from dining_tables where code in ('ZQ5','ZQ7')")).toEqual([{ code: "ZQ7", capacity_max: 6 }]);
    await expect(page.getByRole("button", { name: t("TablesEditor.save"), exact: true })).toBeDisabled(); // 存完不算「还有没保存的」
  });

  test("面板开着时同事归档了这张桌：这边保存不进去，并说明原因", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Overlap"}', 999) returning id`, [branchId()]);
    await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token, pos_x, pos_y) values (1, $1, $2, 'ZQ3', 1, 4, 'e2e-archived-token', 0, 0)`, [branchId(), area!.id]);
    await page.goto(`/branch/${branchId()}/settings/tables`);
    await page.getByRole("tab", { name: /^Overlap/ }).click();
    await page.getByRole("button", { name: /(^|[^A-Za-z0-9])ZQ3(?![0-9])/ }).first().click();
    await page.getByLabel(t("TablesEditor.code"), { exact: true }).fill("ZQ4");

    await query("update dining_tables set is_active = false, pos_x = null, pos_y = null where code = 'ZQ3'"); // 「同事」归档了
    await page.getByRole("button", { name: t("TablesEditor.save"), exact: true }).click();
    await expect(page.getByText(t("TablesEditor.errors.archived"))).toBeVisible();
    expect(await query("select code from dining_tables where area_id = $1", [area!.id])).toEqual([{ code: "ZQ3" }]);
  });
});

test("登录过期：提示固定在顶部，并响一声", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __notes: number };
    w.__notes = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      w.__notes++;
      start.call(this, when);
    };
  });
  let expired = false;
  await page.route("**/api/branch/*/kitchen*", (route) => (expired ? route.fulfill({ status: 401, json: { error: "unauthorized" } }) : route.continue()));
  await page.goto(`/branch/${branchId()}/kitchen`);
  await page.getByRole("heading").first().click(); // 浏览器要有过点击才给出声
  const notes = () => page.evaluate(() => (window as unknown as { __notes: number }).__notes);
  expect(await notes()).toBe(0);
  expired = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const banner = page.getByRole("alert").filter({ hasText: t("SessionExpired.body") });
  await expect(banner).toBeVisible();
  await expect.poll(notes).toBe(2); // 一声「叮」是两个音
  await banner.evaluate((el) => {
    el.parentElement!.append(Object.assign(document.createElement("div"), { style: "height: 3000px" }));
    window.scrollTo(0, 2000);
  });
  await expect.poll(async () => (await banner.boundingBox())?.y).toBe(0);
});

test.describe("超过座位数", () => {
  test.afterEach(async () => {
    const mine = `(select id from dining_tables where area_id in (select id from dining_areas where name->>'en' = 'Small'))`;
    await query(`delete from table_sessions where table_id in ${mine}`); // 会话引用占用，先删
    await query(`delete from table_blocks where table_id in ${mine}`);
    await query(`delete from dining_tables where id in ${mine}`);
    await query(`delete from dining_areas where name->>'en' = 'Small'`);
  });

  test("开台和换桌都只提醒、不拦", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Small"}', 998) returning id`, [branchId()]);
    for (const code of ["ZS1", "ZS2"])
      await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token) values (1, $1, $2, $3, 1, 2, $4)`, [branchId(), area!.id, code, `e2e-over-${code}`]);
    const warning = (code: string) => page.getByText(msg("en", "FloorBoard.overSeats", { code, count: 2, party: 3 }));

    await page.goto(`/branch/${branchId()}`);
    await tableCard(page, "ZS1", "free").getByRole("button", { name: t("FloorBoard.open"), exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(warning("ZS1")).toHaveCount(0);
    await sheet.getByRole("button", { name: t("FloorBoard.guestsMore"), exact: true }).click();
    await expect(warning("ZS1")).toBeVisible();
    await sheet.getByRole("button", { name: t("FloorBoard.openAction"), exact: true }).click();
    await expect(tableCard(page, "ZS1", "dining")).toBeVisible();

    await page.getByRole("button", { name: msg("en", "FloorBoard.details", { code: "ZS1" }), exact: true }).click();
    await sheet.getByRole("button", { name: t("FloorBoard.move"), exact: true }).click();
    await sheet.getByRole("button", { name: /^ZS2/ }).click();
    await expect(warning("ZS2")).toBeVisible();
    await expect(tableCard(page, "ZS2", "dining")).toBeVisible();
  });

  test("换桌时目标桌刚被别的平板开台：只说桌上有客人，两桌都不动", async ({ page }) => {
    const [area] = await query<{ id: number }>(`insert into dining_areas (brand_id, branch_id, name, sort_order) values (1, $1, '{"en":"Small"}', 998) returning id`, [branchId()]);
    for (const code of ["ZS1", "ZS2"])
      await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token) values (1, $1, $2, $3, 1, 2, $4)`, [branchId(), area!.id, code, `e2e-over-${code}`]);
    const other = await page.context().newPage();
    await openTable(page, branchId(), "ZS1");
    await query(`update table_sessions set party_size = 3 where table_id = (select id from dining_tables where code = 'ZS1' and area_id = $1)`, [area!.id]);
    await page.reload();
    await page.route("**/api/branch/*/floor*", (route) => route.abort()); // 这台平板的看板停在旧样子
    await page.getByRole("button", { name: msg("en", "FloorBoard.details", { code: "ZS1" }), exact: true }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: t("FloorBoard.move"), exact: true }).click();
    await openTable(other, branchId(), "ZS2");
    await sheet.getByRole("button", { name: /^ZS2/ }).click();
    await expect(page.getByText(msg("en", "FloorBoard.errors.targetInUse", { code: "ZS2" }))).toBeVisible();
    // 当场数：toHaveCount(0) 会一直等到提示自己消失，永远通过。
    expect(await page.getByText(msg("en", "FloorBoard.overSeats", { code: "ZS2", count: 2, party: 3 })).count()).toBe(0);
    expect(
      await query(`select d.code, s.party_size from table_sessions s join dining_tables d on d.id = s.table_id where d.area_id = $1 and s.status = 'open' order by d.code`, [area!.id]),
    ).toEqual([{ code: "ZS1", party_size: 3 }, { code: "ZS2", party_size: 2 }]);
  });
});

test.describe("食客订座回信丢了", () => {
  const name = `E2E guest ${Date.now() % 100000}`;
  test.afterEach(async () => {
    await query("delete from table_blocks where source = 'reservation' and ref_id in (select id from reservations where guest_name = $1)", [name]);
    await query("delete from reservations where guest_name = $1", [name]);
  });

  test("期间员工改了时间，原样再点：转到原来那条，不订第二条", async ({ page }) => {
    let lose = true;
    await page.route("**/api/book/*/reservations", async (route) => {
      if (!lose) return route.fallback();
      lose = false;
      await route.fetch();
      await route.abort("failed");
    });
    await page.goto("/book/e2e-busy");
    await page.getByRole("button", { name: new RegExp(`^${t("Booking.tomorrow")}`) }).click();
    await timeButtons(page).nth(3).click();
    await page.getByLabel(t("Booking.name"), { exact: true }).fill(name);
    await page.getByLabel(t("Booking.phone"), { exact: true }).fill(`9${String(Date.now()).slice(-7)}`);
    const confirm = page.getByRole("button", { name: t("Booking.confirm"), exact: true });
    await confirm.click();
    await expect(page.getByText(t("Booking.alerts.networkTitle"), { exact: true })).toBeVisible();

    await query("update reservations set start_at = start_at + interval '1 day', end_at = end_at + interval '1 day' where guest_name = $1", [name]);
    await confirm.click();
    await expect(page).toHaveURL(/\/book\/r\/[0-9a-f]{24}/);
    expect(await query("select count(*)::int as n from reservations where guest_name = $1", [name])).toEqual([{ n: 1 }]);
  });
});

test.describe("代点发送途中关掉面板", () => {
  test.use({ storageState: authFile("admin") });
  const second = `(select id from dining_tables where code = 'ZR2')`;
  test.beforeEach(async () => {
    // 单桌测试店只有 R1，这里临时加一张。
    await query(`insert into dining_tables (brand_id, branch_id, area_id, code, capacity_min, capacity_max, qr_token) select 1, branch_id, area_id, 'ZR2', 1, 4, 'e2e-hijack-zr2' from dining_tables where branch_id = $1 and code = 'R1'`, [raceBranchId()]);
  });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await resetTable(page, raceBranchId(), "R1");
    await query(`delete from table_sessions where table_id in ${second}`);
    await query(`delete from table_blocks where table_id in ${second}`);
    await query(`delete from dining_tables where code = 'ZR2'`);
  });

  test("发成功后不把后来打开的另一桌面板抢走", async ({ page }) => {
    await openTable(page, raceBranchId(), "R1");
    await openTable(page, raceBranchId(), "ZR2");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/branch/*/orders", async (route) => {
      if (route.request().method() === "POST") await gate;
      await route.continue();
    });
    const details = (code: string) => page.getByRole("button", { name: msg("en", "FloorBoard.details", { code }), exact: true });
    const panel = page.getByRole("dialog");

    await details("R1").click();
    await panel.getByRole("button", { name: t("FloorBoard.addDishes"), exact: true }).click();
    await panel.getByRole("button", { name: /^Barley Water / }).click();
    await panel.getByRole("button", { name: t("Guest.send") }).click();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await details("ZR2").click();
    await expect(panel).toContainText("ZR2");

    const sent = page.waitForResponse((r) => r.url().endsWith("/orders") && r.request().method() === "POST");
    release();
    await sent;
    await page.waitForTimeout(500); // 成功回调若要抢面板，这时已经抢了
    await expect(panel).toContainText("ZR2");
    expect(await panel.getByText("R1").count()).toBe(0);
  });
});

test("面板关闭动画期间，里面的按钮点不动", async ({ page }) => {
  await page.goto(`/branch/${branchId()}/reservations`);
  await page.getByRole("button", { name: t("Reservations.newBooking"), exact: true }).click();
  // 按 data-slot 找、一次读全：关闭途中的面板按角色查时有时无。
  const state = () =>
    page.locator("[data-slot=sheet-close]").evaluate((el) => {
      const panel = el.closest("[data-slot=sheet-content]")!;
      return {
        closing: panel.hasAttribute("data-ending-style"),
        opening: panel.hasAttribute("data-starting-style") || panel.getAnimations().length > 0,
        pointer: getComputedStyle(el).pointerEvents,
      };
    });
  // 要等打开动画走完再关：中途反向时浏览器按已走的进度缩短过渡，面板几乎立刻就卸掉了。
  await expect.poll(state).toEqual({ closing: false, opening: false, pointer: "auto" });
  await page.addStyleTag({ content: "[data-slot=sheet-content]{transition-duration:30s !important}" }); // 把关闭动画放慢，好在中途看
  await page.keyboard.press("Escape");
  await expect.poll(state).toMatchObject({ closing: true, pointer: "none" });
});
