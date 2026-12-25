import { expect, test } from "@playwright/test";
import { insertMember, memberRow, query } from "./db";
import { authFile } from "./env";
import { msg } from "./i18n";

// 总部冒烟：总部管理员能打开看板和各总部页面；分店经理访问 /hq 得到 403。
test.describe("总部管理员", () => {
  test.use({ storageState: authFile("admin") });

  test("看板和总部页面都能打开", async ({ page }) => {
    for (const [path, heading] of [
      ["/hq", msg("en", "Dashboard.title")],
      ["/hq/branches", msg("en", "HqOverview.title")],
      ["/hq/menu", msg("en", "HqMenu.title")],
      ["/hq/members", msg("en", "Members.title")],
      ["/hq/staff", msg("en", "StaffAdmin.title")],
    ] as const) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      const title = page.getByRole("heading", { level: 1, name: heading });
      await expect(title, path).toBeVisible();
      // 手机：顶栏已经写着页面名，页内标题只留给读屏（sr-only 是 1×1）
      await page.setViewportSize({ width: 375, height: 812 });
      await expect(page.getByRole("banner").getByText(heading, { exact: true }).first(), path).toBeVisible();
      expect((await title.boundingBox())!.width, path).toBeLessThanOrEqual(1);
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });

  test("看板有「导出」菜单，四份 CSV 都能下载（200、text/csv、带 BOM），错误的范围是 400", async ({ page }) => {
    await page.goto("/hq?range=30d");
    await page.getByRole("button", { name: msg("en", "Dashboard.export.menuLabel"), exact: true }).click();
    for (const kind of ["daily", "branches", "ledger", "dishes"] as const) {
      const item = page.getByRole("menuitem", { name: new RegExp(msg("en", `Dashboard.export.${kind}`)) });
      await expect(item).toBeVisible();
      const href = await item.getAttribute("href");
      expect(href).toBe(`/hq/export?kind=${kind}&range=30d`);
      const res = await page.request.get(href!);
      expect(res.status(), kind).toBe(200);
      expect(res.headers()["content-type"]).toContain("text/csv");
      expect(res.headers()["content-disposition"]).toContain("attachment");
      expect([...(await res.body()).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    }
    expect((await page.request.get("/hq/export?kind=daily&range=custom&from=2026-01-01&to=2026-12-31")).status()).toBe(400);
  });

  test("会员匿名化：确认面板说明不可逆，确认后姓名和号码被清掉，页面显示已匿名", async ({ page }) => {
    const name = `Anon Target ${Date.now() % 100000}`;
    const phone = `+659${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    const id = await insertMember(name, phone);

    await page.goto(`/hq/members/${id}`);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByText(phone)).toBeVisible();
    await page.getByRole("button", { name: msg("en", "Privacy.button"), exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText(msg("en", "Privacy.irreversible"))).toBeVisible();
    await sheet.getByRole("button", { name: msg("en", "Privacy.cancel"), exact: true }).click();
    expect((await memberRow(id))?.anonymised_at).toBeNull(); // 取消 = 什么都没改

    await page.getByRole("button", { name: msg("en", "Privacy.button"), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: msg("en", "Privacy.confirm"), exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: msg("en", "Members.anonymisedMember") })).toBeVisible();
    await expect(page.getByText(phone)).toHaveCount(0);
    await expect(page.getByText(name)).toHaveCount(0);
    await expect(page.getByRole("button", { name: msg("en", "Privacy.button"), exact: true })).toHaveCount(0); // 已匿名：没有再次匿名的入口
    const row = await memberRow(id);
    expect(row?.anonymised_at).not.toBeNull();
    expect(row?.name).toBe("Anonymised");
    expect(row?.phone).toBe(`anon:${id}`);

    // 列表里按号码再也搜不到它
    const query = phone.slice(3);
    await page.goto(`/hq/members?q=${query}`);
    await expect(page.getByText(msg("en", "Members.noMatchTitle", { query }))).toBeVisible();
  });

  test("新建门店提交出错后，「复制自」还停在选的那家", async ({ page }) => {
    await page.goto("/hq/branches/new");
    const source = page.getByLabel(msg("en", "BranchForm.copyFrom"), { exact: true });
    await source.selectOption({ index: 1 });
    const picked = await source.inputValue();
    await page.getByLabel("Booking link name").fill("chinatown"); // 已被占用
    await page.getByLabel("Name in English").fill("Duplicate");
    await page.getByRole("button", { name: msg("en", "BranchForm.create"), exact: true }).click();
    await expect(page.getByText(msg("en", "BranchForm.errors.slugTaken"), { exact: true })).toBeVisible();
    await expect(source).toHaveValue(picked);
  });

  test("员工编辑面板：别人刚改过就不保存，填的内容留着，能载入最新内容", async ({ page }) => {
    const branchId = Number(process.env.E2E_BRANCH_ID);
    await query("insert into staff_users (email, name, password_hash, role, branch_id, locale) values ($1, $2, 'x', 'branch_manager', $3, 'en')", ["stale@e2e.test", "Stale Panel", branchId]);
    await page.goto("/hq/staff");
    await page.getByRole("button", { name: msg("en", "StaffAdmin.actionsFor", { name: "Stale Panel" }), exact: true }).click();
    await page.getByRole("menuitem", { name: msg("en", "StaffAdmin.edit"), exact: true }).click();
    const panel = page.getByRole("dialog");
    const name = panel.getByLabel(msg("en", "StaffAdmin.name"), { exact: true });
    const role = panel.getByLabel(msg("en", "StaffAdmin.role"), { exact: true });
    await name.fill("Renamed In Panel");

    await query("update staff_users set role = 'branch_staff' where email = $1", ["stale@e2e.test"]); // 「别人」降级了这个账号
    await panel.getByRole("button", { name: msg("en", "StaffAdmin.save"), exact: true }).click();
    await expect(panel.getByRole("alert")).toContainText(msg("en", "StaffAdmin.errors.changed"));
    await expect(name).toHaveValue("Renamed In Panel");

    await panel.getByRole("button", { name: msg("en", "StaffAdmin.reload"), exact: true }).click();
    await expect(name).toHaveValue("Stale Panel");
    await expect(role).toHaveValue("branch_staff");
    await expect(panel.getByRole("alert")).toHaveCount(0);
  });
});

test.describe("分店经理", () => {
  test.use({ storageState: authFile("manager-en") });

  test("访问 /hq 和 /hq/staff 是 403", async ({ page }) => {
    for (const path of ["/hq", "/hq/staff"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(403);
      await expect(page.getByRole("heading", { name: msg("en", "Forbidden.title") }), path).toBeVisible();
    }
  });

  test("看板导出地址是 403，没有数据泄露", async ({ page }) => {
    const res = await page.request.get("/hq/export?kind=daily&range=7d");
    expect(res.status()).toBe(403);
    expect(res.headers()["content-type"] ?? "").not.toContain("text/csv");
  });

  test("本店的员工账号页能打开，看得到自己，且自己没有操作菜单", async ({ page }) => {
    const response = await page.goto(`/branch/${process.env.E2E_BRANCH_ID}/settings/staff`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: msg("en", "StaffAdmin.title") })).toBeVisible();
    await expect(page.getByRole("button", { name: msg("en", "StaffAdmin.newAccount"), exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: msg("en", "StaffAdmin.actionsFor", { name: "E2E Manager EN" }), exact: true })).toHaveCount(0);
  });
});
