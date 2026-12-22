import { expect, test, type Locator } from "@playwright/test";
import { qrTokenOf } from "./db";
import { authFile } from "./env";
import { busyBranchId, guestPhone, resetTable, tableCard } from "./helpers";
import { localeTag, msg } from "./i18n";

// ARCHITECTURE §41 的验收指标。别处已经量的不重复：
//   订座 ≤ 4 次点击、≤ 30 秒          smoke.spec.ts
//   触控 ≥ 44px、不横向滚动、axe       a11y.spec.ts（全部页面）和 ordering.spec.ts（点单弹层）
// 这里量：桌态密度、时间轴密度、散客开台和加菜的点击数。门店是按 pnpm demo 同一套造的「周五晚高峰」。

const VIEWPORT = { width: 1024, height: 768 };

for (const locale of ["en", "zh"] as const) {
  test.describe(`验收指标（${locale}）`, () => {
    test.use({ storageState: authFile(`busy-${locale}`), locale: localeTag[locale], viewport: VIEWPORT, hasTouch: true });

    test(`1024×768 不滚动：桌态 ≥ 15 张桌，时间轴 ≥ 7 行（${locale}）`, async ({ page }) => {
      await page.goto(`/branch/${busyBranchId()}`);
      await expect(page.getByRole("article").first()).toBeVisible();
      expect(await fullyVisible(page.getByRole("article")), "桌卡").toBeGreaterThanOrEqual(15);

      await page.goto(`/branch/${busyBranchId()}/reservations`);
      await page.getByRole("button", { name: msg(locale, "Reservations.views.timeline"), exact: true }).tap();
      const rows = page.locator("[data-table]");
      await expect(rows.first()).toBeVisible();
      expect(await fullyVisible(rows), "时间轴行").toBeGreaterThanOrEqual(7);
    });
  });
}

test.describe("验收指标：点击次数", () => {
  test.use({ storageState: authFile("busy-en") });

  test("散客开台 ≤ 2 次点击，无选项的菜 1 次点击进购物车", async ({ page: staff, browser }) => {
    await staff.goto(`/branch/${busyBranchId()}`);
    const free = staff.getByRole("article", { name: new RegExp(`, ${msg("en", "TableStatus.free")}$`) }).first();
    const code = (await free.getAttribute("aria-label"))!.split(",")[0]!;

    await free.getByRole("button", { name: msg("en", "FloorBoard.open"), exact: true }).click();
    await staff.getByRole("dialog").getByRole("button", { name: msg("en", "FloorBoard.openAction"), exact: true }).click(); // 第 2 下，人数有默认值
    await expect(tableCard(staff, code, "dining")).toBeVisible();

    const phone = await guestPhone(browser);
    try {
      await phone.page.goto(`/t/${await qrTokenOf(busyBranchId(), code)}`);
      await phone.page.getByRole("button", { name: msg("en", "Guest.add", { name: "Barley Water" }), exact: true }).click();
      await expect(phone.page.getByRole("button", { name: msg("en", "Guest.viewCart") })).toBeVisible();
      await expect(phone.page.getByRole("dialog")).toHaveCount(0);
    } finally {
      await phone.context.close();
      await resetTable(staff, busyBranchId(), code);
    }
  });
});

/** 整个落在当前视口里、且没被别的东西（吸顶栏、底部标签栏）盖住的元素个数。 */
async function fullyVisible(locator: Locator): Promise<number> {
  return locator.evaluateAll((nodes) =>
    nodes.filter((node) => {
      const r = node.getBoundingClientRect();
      if (r.width === 0 || r.top < 0 || r.bottom > window.innerHeight + 0.5) return false;
      // 横向滚动过的时间轴行比屏幕宽：取它露在屏幕里那一段的中点。
      const x = (Math.max(r.left, 0) + Math.min(r.right, window.innerWidth)) / 2;
      return [r.top + 2, r.bottom - 2].every((y) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (node === hit || node.contains(hit));
      });
    }).length,
  );
}
