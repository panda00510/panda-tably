import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { query } from "./db";
import { ACCOUNTS, authFile, type AccountKey } from "./env";
import { loseReplies, raceBranchId } from "./helpers";
import { msg } from "./i18n";

// 员工订座面板的草稿（M21）：登录过期被送去登录页，回来内容还在；按账号和门店分开；订上、存上或主动返回后清掉。
const branchId = () => Number(process.env.E2E_BRANCH_ID);
const t = (key: string, vars?: Record<string, string>) => msg("en", key, vars);
test.use({ storageState: authFile("manager-en"), viewport: { width: 1180, height: 820 } });

const name = `E2E draft ${Date.now() % 100000}`;
const booked = () => query<{ guest_name: string; note: string; party_size: number }>("select guest_name, note, party_size from reservations where guest_name like $1", [`${name}%`]);
test.afterEach(async () => {
  await query("delete from table_blocks where source = 'reservation' and ref_id in (select id from reservations where guest_name like $1)", [`${name}%`]);
  await query("delete from reservations where guest_name like $1", [`${name}%`]);
});

const sheetOf = (page: Page) => page.getByRole("dialog");
const field = (page: Page, key: "name" | "phone" | "note" | "guests") => sheetOf(page).getByLabel(t(`Reservations.form.${key}`), { exact: key !== "note" });
const newButton = (page: Page) => page.getByRole("button", { name: t("Reservations.newBooking"), exact: true }).first();
const times = (page: Page) => sheetOf(page).getByRole("button", { name: /^\d{1,2}:\d{2}\s[AP]M$/ });
const submit = (page: Page) => sheetOf(page).getByRole("button", { name: /^Book \d/ });

async function openTomorrow(page: Page, branch = branchId()) {
  await page.goto(`/branch/${branch}/reservations`);
  await page.getByRole("button", { name: t("Reservations.nextDay"), exact: true }).click();
  await expect(page).toHaveURL(/\?date=/);
}

async function fillNew(page: Page) {
  await newButton(page).click();
  await field(page, "name").fill(name);
  await field(page, "phone").fill("91230002");
  await field(page, "note").fill("window seat");
  await times(page).nth(1).click();
}

/** 已经在登录页：用这个账号登进去。 */
async function login(page: Page, account: AccountKey) {
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel(t("Auth.email"), { exact: true }).fill(ACCOUNTS[account].email);
  await page.getByLabel(t("Auth.password"), { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: t("Auth.submit"), exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function expireAndSubmit(page: Page, context: BrowserContext, button = submit(page)) {
  await context.clearCookies();
  await button.click();
  await expect(page).toHaveURL(/\/login/);
}

for (const reloaded of [false, true]) {
  test(`新建：提交时登录过期${reloaded ? "、页面又被刷新过" : ""}，重新登录后内容都在；订上后不再留着`, async ({ page, context }) => {
  await openTomorrow(page);
  await fillNew(page);
  const label = (await submit(page).textContent())!;
  await expireAndSubmit(page, context);
  if (reloaded) await page.reload(); // 平板回收了后台标签页、或员工手动刷新
  await login(page, "manager-en");

  await expect(field(page, "name")).toHaveValue(name);
  await expect(field(page, "phone")).toHaveValue("91230002");
  await expect(field(page, "note")).toHaveValue("window seat");
  await expect(submit(page)).toHaveText(label); // 选的时间也还在
  await submit(page).click();
  await expect(sheetOf(page)).toHaveCount(0);
  expect(await booked()).toEqual([{ guest_name: name, note: "window seat", party_size: 2 }]);

  await page.reload();
  await newButton(page).click();
  await expect(field(page, "name")).toHaveValue("");
  });
}

test("换账号、换门店都看不到别人的草稿", async ({ page, context }) => {
  await openTomorrow(page);
  await fillNew(page);
  await expireAndSubmit(page, context);
  await login(page, "admin"); // 回到同一门店的订座页
  await expect(page).toHaveURL(new RegExp(`/branch/${branchId()}/reservations`));
  await newButton(page).click(); // 面板要是自己弹出来了，这里会被遮住点不到
  await expect(field(page, "name")).toHaveValue("");

  await field(page, "name").fill(`${name} admin`);
  await page.goto(`/branch/${raceBranchId()}/reservations`); // 同一个账号换门店
  await newButton(page).click();
  await expect(field(page, "name")).toHaveValue("");
});

test("主动返回或关掉面板就清掉", async ({ page }) => {
  await openTomorrow(page);
  for (const leave of [() => sheetOf(page).getByRole("button", { name: t("Reservations.back"), exact: true }).click(), () => page.keyboard.press("Escape")]) {
    await fillNew(page);
    await leave();
    await expect(sheetOf(page)).toHaveCount(0);
    await page.reload();
    await newButton(page).click();
    await expect(field(page, "name")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);
  }
});

test("修改：保存时登录过期，回来改动还在；只写改过的字段，同事期间改的不盖掉", async ({ page, context }) => {
  await openTomorrow(page);
  await fillNew(page);
  await submit(page).click();
  await expect(sheetOf(page)).toHaveCount(0);
  const openEdit = async () => {
    await page.getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: t("Reservations.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("Reservations.editDetails"), exact: true }).click();
  };
  await openEdit();
  await field(page, "note").fill("birthday cake");
  await query("update reservations set party_size = 1 where guest_name = $1", [name]); // 「同事」改了人数
  const save = sheetOf(page).getByRole("button", { name: t("Reservations.edit.submit"), exact: true });
  await expireAndSubmit(page, context, save);
  // 列表晚一点才到：页面手里还是过期前的旧数据时，面板不能按旧数据打开。
  await page.route("**/api/branch/*/reservations*", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => {});
  });
  await login(page, "manager-en");

  await expect(field(page, "note")).toHaveValue("birthday cake");
  await expect(field(page, "guests")).toHaveValue("1"); // 没动过的格子跟上现在的值
  await save.click();
  await expect(sheetOf(page)).toHaveCount(0);
  await expect.poll(booked).toEqual([{ guest_name: name, note: "birthday cake", party_size: 1 }]);

  await page.reload();
  await openEdit();
  await field(page, "note").fill("typed then cancelled");
  await sheetOf(page).getByRole("button", { name: t("Reservations.back"), exact: true }).click();
  await page.reload();
  await openEdit();
  await expect(field(page, "note")).toHaveValue("birthday cake");
});

// 候位登记表单（M23）：和订座面板同一套草稿。
test.describe("候位登记", () => {
  const rows = () => query<{ name: string; party_size: number; phone: string | null; note: string | null }>("select name, party_size, phone, note from waitlist_entries where name like $1", [`${name}%`]);
  test.afterEach(async () => {
    await query("delete from waitlist_entries where name like $1", [`${name}%`]);
  });

  async function openWaitlist(page: Page, branch = branchId()) {
    await page.goto(`/branch/${branch}/reservations`);
    await page.getByRole("button", { name: new RegExp(`^${t("Reservations.views.waitlist")}`) }).click();
  }
  const openAdd = (page: Page) => page.getByRole("button", { name: t("Waitlist.add"), exact: true }).first().click();
  const input = (page: Page, key: "name" | "phone" | "note" | "guests") => sheetOf(page).getByLabel(t(`Waitlist.${key}`), { exact: key === "name" || key === "guests" });
  const add = (page: Page) => sheetOf(page).getByRole("button", { name: t("Waitlist.submit"), exact: true });
  async function fill(page: Page) {
    await openAdd(page);
    await input(page, "name").fill(name);
    await input(page, "guests").fill("3");
    await input(page, "phone").fill("91230009");
    await input(page, "note").fill("by the door");
  }

  for (const reloaded of [false, true]) {
    test(`提交时登录过期${reloaded ? "、页面又被刷新过" : ""}，重新登录后内容都在；登记上后不再留着`, async ({ page, context }) => {
      await openWaitlist(page);
      await fill(page);
      await expireAndSubmit(page, context, add(page));
      if (reloaded) await page.reload();
      await login(page, "manager-en");

      await expect(input(page, "name")).toHaveValue(name);
      await expect(input(page, "guests")).toHaveValue("3");
      await expect(input(page, "phone")).toHaveValue("91230009");
      await expect(input(page, "note")).toHaveValue("by the door");
      await add(page).click();
      await expect(sheetOf(page)).toHaveCount(0);
      expect(await rows()).toEqual([{ name, party_size: 3, phone: "+6591230009", note: "by the door" }]);

      await page.reload();
      await openAdd(page);
      await expect(input(page, "name")).toHaveValue("");
    });
  }

  test("回信丢了、刷新后原样再登记：只有一条", async ({ page }) => {
    const net = await loseReplies(page, "**/reservations**");
    await openWaitlist(page);
    await fill(page);
    net.on = true;
    await add(page).click();
    await expect.poll(rows).toHaveLength(1);
    net.on = false;
    await page.reload();
    await expect(input(page, "name")).toHaveValue(name);
    await add(page).click();
    await expect(sheetOf(page)).toHaveCount(0);
    expect(await rows()).toHaveLength(1);
  });

  test("换账号、换门店看不到；返回或关掉就清掉", async ({ page, context }) => {
    await openWaitlist(page);
    await fill(page);
    await expireAndSubmit(page, context, add(page));
    await login(page, "admin");
    await expect(page).toHaveURL(new RegExp(`/branch/${branchId()}/reservations`));
    await openAdd(page); // 面板要是自己弹出来了，这里会被遮住点不到
    await expect(input(page, "name")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(sheetOf(page)).toHaveCount(0);

    await openWaitlist(page, raceBranchId());
    await openAdd(page);
    await expect(input(page, "name")).toHaveValue("");
    await page.keyboard.press("Escape");

    for (const leave of [() => sheetOf(page).getByRole("button", { name: t("Waitlist.back"), exact: true }).click(), () => page.keyboard.press("Escape")]) {
      await openWaitlist(page);
      await fill(page);
      await leave();
      await expect(sheetOf(page)).toHaveCount(0);
      await page.reload();
      await openAdd(page);
      await expect(input(page, "name")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(sheetOf(page)).toHaveCount(0);
    }
  });
});
