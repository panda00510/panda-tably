import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { query } from "./db";
import { authFile } from "./env";
import { msg } from "./i18n";

// 菜品照片和标签：总部管理员给一道菜上传照片（现场生成的测试图）、打标签，列表里看得到；删掉照片后地址 404。
test.describe("菜品照片", () => {
  test.use({ storageState: authFile("admin") });

  test("上传 → 列表缩略图 → /media 输出 → 删除", async ({ page }) => {
    const photo = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 120, g: 70, b: 30 } } })
      .jpeg()
      .toBuffer();
    const openDish = () => page.getByRole("link", { name: /^Teh Tarik/ }).click();
    const save = async () => {
      await page.getByRole("button", { name: msg("en", "ItemEditor.save"), exact: true }).click();
      await expect(page).toHaveURL(/\/hq\/menu$/);
    };
    const thumbnail = page.getByRole("link", { name: /^Teh Tarik/ }).locator("img");

    await page.goto("/hq/menu");
    await expect(thumbnail).toHaveCount(0);
    await openDish();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: msg("en", "PhotoField.add"), exact: true }).click();
    await (await chooser).setFiles({ name: "teh.jpg", mimeType: "image/jpeg", buffer: photo });

    // 选了照片还没上传就保存：拦住，不丢图。
    await page.getByRole("button", { name: msg("en", "ItemEditor.save"), exact: true }).click();
    await expect(page.getByText(msg("en", "ItemEditor.errors.photoPending"))).toBeVisible();
    await page.getByRole("button", { name: msg("en", "PhotoField.use"), exact: true }).click();
    await expect(page.getByRole("button", { name: msg("en", "PhotoField.replace"), exact: true })).toBeVisible();
    await page.getByRole("button", { name: msg("en", "DishTags.diet.signature"), exact: true }).click();
    await save();

    await expect(thumbnail).toBeVisible();
    await expect(page.getByRole("link", { name: /^Teh Tarik/ }).getByText(msg("en", "DishTags.diet.signature"), { exact: true })).toBeVisible();
    const src = (await thumbnail.getAttribute("src"))!;
    expect(src).toMatch(/^\/media\/[0-9a-f]{64}\.webp$/);
    const served = await page.request.get(src);
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/webp");
    expect(served.headers()["cache-control"]).toContain("immutable");
    const meta = await sharp(await served.body()).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 900]);

    await openDish();
    await page.getByRole("button", { name: msg("en", "PhotoField.remove"), exact: true }).click();
    await save();
    await expect(thumbnail).toHaveCount(0);
    expect((await page.request.get(src)).status()).toBe(404);
  });
});

// 菜品编辑器：出错要有反应，没保存的内容不能悄悄丢。
test.describe("菜品编辑器", () => {
  test.use({ storageState: authFile("admin") });

  test("缺价格点保存有提示并跳到价格框；填了内容点侧栏链接先问", async ({ page }) => {
    await page.goto("/hq/menu/items/new");
    const name = page.getByLabel(msg("en", "ItemEditor.nameIn", { language: "English" }), { exact: true });
    await name.fill("Unsaved dish");
    await page.getByRole("button", { name: msg("en", "ItemEditor.create"), exact: true }).click();
    await expect(page.getByText(msg("en", "ItemEditor.errors.fix"), { exact: true })).toBeVisible();
    await expect(page.getByLabel(msg("en", "ItemEditor.price"), { exact: true })).toBeFocused();

    let asked = "";
    page.once("dialog", (dialog) => {
      asked = dialog.message();
      void dialog.dismiss();
    });
    await page.getByRole("link", { name: msg("en", "StaffShell.dashboard"), exact: true }).click();
    expect(asked).toBe(msg("en", "SaveBar.leave"));
    await expect(page).toHaveURL(/\/hq\/menu\/items\/new$/);
    await expect(name).toHaveValue("Unsaved dish");
  });

  test("没保存就点归档，填的内容还在", async ({ page }) => {
    await page.goto("/hq/menu");
    await page.getByRole("link", { name: /^Teh Tarik/ }).click();
    const name = page.getByLabel(msg("en", "ItemEditor.nameIn", { language: "English" }), { exact: true });
    await name.fill("Teh Tarik unsaved edit");
    const button = (key: string) => page.getByRole("button", { name: msg("en", key), exact: true });
    await button("ItemEditor.archive").click();
    await button("ItemEditor.confirmArchive").click();
    await expect(button("ItemEditor.restore")).toBeVisible();
    await expect(name).toHaveValue("Teh Tarik unsaved edit");
    await button("ItemEditor.restore").click();
    await expect(button("ItemEditor.archive")).toBeVisible();
    await expect(name).toHaveValue("Teh Tarik unsaved edit");
  });

  test("别人刚改过这道菜：拒绝保存、内容留着、能载入最新内容", async ({ page }) => {
    await page.goto("/hq/menu");
    await page.getByRole("link", { name: /^Teh Tarik/ }).click();
    const price = page.getByLabel(msg("en", "ItemEditor.price"), { exact: true });
    const description = page.getByLabel(msg("en", "ItemEditor.descriptionIn", { language: "English" }), { exact: true });
    const [before, original] = [await price.inputValue(), await description.inputValue()];
    await description.fill("Draft that must survive");

    // 「别人」在这期间改了价格。
    const bump = (cents: number) => query("update menu_items set price_cents = price_cents + $1 where name->>'en' = 'Teh Tarik'", [cents]);
    await bump(100);
    await page.getByRole("button", { name: msg("en", "ItemEditor.save"), exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: msg("en", "ItemEditor.errors.conflict") });
    await expect(alert).toBeVisible();
    await expect(description).toHaveValue("Draft that must survive");
    await expect(price).toHaveValue(before);

    await alert.getByRole("button", { name: msg("en", "ItemEditor.reload"), exact: true }).click();
    await expect(price).toHaveValue((Number(before) + 1).toFixed(2));
    await expect(description).toHaveValue(original);
    await expect(alert).toHaveCount(0);
    await bump(-100);
  });
});

test.describe("两个总部管理员撞车", () => {
  test.use({ storageState: authFile("admin") });

  const doomed = async () =>
    (await query<{ id: number }>(`insert into menu_categories (brand_id, name, sort_order) values (1, '{"en":"Doomed"}', 999) returning id`))[0]!.id;
  test.afterEach(async () => {
    await query(`delete from menu_items where category_id in (select id from menu_categories where name->>'en' = 'Doomed')`);
    await query(`delete from menu_categories where name->>'en' = 'Doomed'`);
  });

  test("保存时分类刚被删掉：说清楚、下拉框换成现有分类、填的内容还在", async ({ page }) => {
    const id = await doomed();
    await page.goto("/hq/menu/items/new");
    const name = page.getByLabel(msg("en", "ItemEditor.nameIn", { language: "English" }), { exact: true });
    const category = page.getByLabel(msg("en", "ItemEditor.category"), { exact: true });
    await name.fill("Orphan dish");
    await page.getByLabel(msg("en", "ItemEditor.price"), { exact: true }).fill("1.00");
    await category.selectOption(String(id));
    await query("delete from menu_categories where id = $1", [id]);
    await page.getByRole("button", { name: msg("en", "ItemEditor.create"), exact: true }).click();
    await expect(page.getByText(msg("en", "ItemEditor.errors.categoryGone"), { exact: true })).toBeVisible();
    await expect(category.locator(`option[value="${id}"]`)).toHaveCount(0);
    await expect(category).toHaveValue("");
    await expect(name).toHaveValue("Orphan dish");
  });

  test("确认删分类时里面刚被别人加了菜：不删，列表换成最新的并说明还有几道菜", async ({ page }) => {
    const id = await doomed();
    await page.goto("/hq/menu");
    const section = page.getByRole("region", { name: "Doomed" });
    await section.getByRole("button", { name: msg("en", "HqMenu.categoryActions", { category: "Doomed" }), exact: true }).click();
    await page.getByRole("menuitem", { name: msg("en", "HqMenu.delete"), exact: true }).click();
    await query(`insert into menu_items (brand_id, category_id, name, price_cents) values (1, $1, '{"en":"Sneaked in"}', 100)`, [id]);
    await section.getByRole("button", { name: msg("en", "HqMenu.delete"), exact: true }).click();
    await expect(section.getByText(/^This category still has 1 dish,/)).toBeVisible();
    await expect(section.getByText("Sneaked in", { exact: true })).toBeVisible();
  });
});
