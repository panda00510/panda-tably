import { expect, test, type Locator } from "@playwright/test";
import { qrTokenOf, query } from "./db";
import { authFile, BASE_URL } from "./env";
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

test("桌卡上的时长和下一个订座钟点并排时，两样都显示全（中英，平板竖屏到桌面）", async ({ browser }) => {
  // 一张用餐中、后面还有订座的桌，开台 2 小时 58 分：卡片第三行最挤的样子。
  await query(
    `update table_sessions s set opened_at = now() - interval '178 minutes' from dining_tables d
      where d.id = s.table_id and d.branch_id = $1 and d.code = 'A5' and s.status = 'open'`,
    [busyBranchId()],
  );
  for (const locale of ["en", "zh"] as const) {
    const context = await browser.newContext({ storageState: authFile(`busy-${locale}`), locale: localeTag[locale] });
    const page = await context.newPage();
    await page.goto(`/branch/${busyBranchId()}`);
    const card = tableCard(page, "A5", "dining", locale);
    await expect(card).toContainText(/\d{2}:\d{2}/);
    for (const [width, height] of [[768, 1024], [1024, 768], [1280, 800], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      const cut = await page.getByRole("article").locator("span.truncate").evaluateAll((spans) => spans.filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent));
      expect(cut, `${locale} ${width}`).toEqual([]);
      // 有没有「已订」的桌取决于跑测试的钟点：把最长的常见状态行塞进一张卡量一下，结果就和钟点无关。
      const overflow = await page.getByRole("article").first().locator("p span.truncate").first().evaluate((span, texts) => {
        const old = span.textContent;
        const tooLong = texts.filter((text) => ((span.textContent = text), span.scrollWidth > span.clientWidth));
        span.textContent = old;
        return tooLong;
      }, locale === "en" ? ["Reserved · 88:88", "Dining · 10 guests"] : ["已订 · 88:88", "用餐中 · 10 位"]);
      expect(overflow, `${locale} ${width}`).toEqual([]);
    }
    await context.close();
  }
});

test("超长内容不撑破页面，日期和提示不被截断（长地址、长备注，手机竖屏和横屏）", async ({ browser }) => {
  const busy = busyBranchId();
  const word = "Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewissenhaftschaferswess";
  const [{ address } = { address: {} }] = await query<{ address: unknown }>("select address from branches where id = $1", [busy]);
  const notes = await query<{ id: number; note: string | null }>("select l.id, l.note from order_lines l join order_batches b on b.id = l.batch_id where b.branch_id = $1", [busy]);
  const [{ public_code: code } = { public_code: "" }] = await query<{ public_code: string }>("select public_code from reservations where branch_id = $1 and status = 'confirmed' limit 1", [busy]);
  await query("update branches set address = $2 where id = $1", [busy, { en: word, zh: word }]);
  await query("update order_lines set note = $2 where id = any($1)", [notes.map((n) => n.id), word]);
  const overflow = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const guest = await guestPhone(browser, "zh");
  const staff = await browser.newContext({ storageState: authFile("busy-zh"), locale: localeTag.zh });
  const admin = await browser.newContext({ storageState: authFile("admin"), locale: localeTag.zh });
  await admin.addCookies([{ name: "NEXT_LOCALE", value: "zh", url: BASE_URL }]); // 中文日期比英文宽，截断出在中文界面
  try {
    const page = await staff.newPage();
    for (const [width, height] of [[375, 812], [667, 375]] as const) {
      await guest.page.setViewportSize({ width, height });
      for (const path of ["/book", "/book/e2e-busy", `/book/r/${code}`]) {
        await guest.page.goto(path);
        await expect(guest.page.getByText(word).first()).toBeVisible();
        await expect.poll(() => guest.page.evaluate(overflow), { message: `${path} ${width}` }).toBeLessThanOrEqual(0);
        // 确认页的卡片会把伸出去的部分裁掉，页面不横向滚动，要看文字自己那一段。
        expect(await guest.page.getByText(word).first().evaluate((e) => e.scrollWidth - e.clientWidth), `${path} ${width} 地址`).toBeLessThanOrEqual(0);
      }
      await page.setViewportSize({ width, height });
      await page.goto(`/branch/${busy}/kitchen`);
      await expect(page.getByText(word).first()).toBeVisible();
      await expect.poll(() => page.evaluate(overflow), { message: `出单 ${width}` }).toBeLessThanOrEqual(0);
    }
    // 账单里的备注不能伸到面板外面。
    await page.setViewportSize({ width: 812, height: 375 });
    await page.goto(`/branch/${busy}`);
    await tableCard(page, "A3", "dining", "zh").getByRole("button", { name: msg("zh", "FloorBoard.bill"), exact: true }).click();
    const note = page.getByRole("dialog").getByText(word).first();
    await expect(note).toBeVisible();
    expect(await note.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);

    const hq = await admin.newPage();
    const uncut = (selector: string) => hq.locator(selector).evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    await hq.setViewportSize({ width: 667, height: 375 });
    await hq.goto("/hq/members");
    await expect(hq.locator("[data-last-visit]").first()).toBeVisible();
    expect(await uncut("[data-last-visit]"), "会员列表日期").toEqual([]);
    await hq.setViewportSize({ width: 1280, height: 800 });
    const [{ id } = { id: 0 }] = await query<{ id: number }>("select m.id from members m join reservations r on r.phone = m.phone where r.status = 'completed' limit 1");
    await hq.goto(`/hq/members/${id}`);
    await expect(hq.locator("main dd").first()).toBeVisible();
    expect(await uncut("main dd"), "会员详情").toEqual([]);
  } finally {
    await Promise.all([guest.context.close(), staff.close(), admin.close()]);
    await query("update branches set address = $2 where id = $1", [busy, address]);
    for (const n of notes) await query("update order_lines set note = $2 where id = $1", [n.id, n.note]);
  }
});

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
