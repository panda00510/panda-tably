import { expect, test } from "@playwright/test";
import { query } from "./db";
import { authFile } from "./env";
import { msg } from "./i18n";

// 改营业时间前提示受影响的预订（D40）。做完把特殊日期和预订删掉，不影响别的用例。
test.use({ storageState: authFile("manager-en"), locale: "en-US" });

const t = (key: string, vars?: Record<string, string | number>) => msg("en", key, vars);

test("把有预订的那天设为休息：先列出名单，仍然保存才生效", async ({ page }) => {
  const branchId = Number(process.env.E2E_BRANCH_ID);
  const zone = process.env.E2E_TIMEZONE!;
  const name = `E2E hours ${Date.now() % 100000}`;
  // 放在 20 天后，和别的用例的预订错开。
  const [{ date } = { date: "" }] = await query<{ date: string }>("select ((now() at time zone $1)::date + 20)::text as date", [zone]);
  const special = () => query("select 1 from branch_special_dates where branch_id = $1 and date = $2", [branchId, date]);
  await query(
    `insert into reservations (branch_id, guest_name, phone, party_size, start_at, end_at, locale, idempotency_key)
     values ($1, $2, '+6591234567', 2, ($3::date + time '12:00') at time zone $4, ($3::date + time '13:00') at time zone $4, 'en', $2)`,
    [branchId, name, date, zone],
  );

  try {
    await page.goto(`/branch/${branchId}/settings/special-dates`);
    await page.getByRole("button", { name: t("SpecialDates.addDate"), exact: true }).click();
    await page.getByLabel(t("SpecialDates.date"), { exact: true }).last().fill(date);
    await page.getByRole("button", { name: t("SpecialDates.save"), exact: true }).click();

    const notice = page.getByRole("alert").filter({ hasText: t("AffectedBookings.body") });
    await expect(notice.getByText(name, { exact: true })).toBeVisible();
    await expect(notice.getByRole("link")).toHaveAttribute("href", new RegExp(`/branch/${branchId}/reservations\\?date=${date}$`));
    expect(await special()).toHaveLength(0);

    await notice.getByRole("button", { name: t("AffectedBookings.confirm"), exact: true }).click();
    await expect(page.getByText(t("SpecialDates.saved"), { exact: true })).toBeVisible();
    await expect(notice).toHaveCount(0);
    expect(await special()).toHaveLength(1);
  } finally {
    await query("delete from branch_special_dates where branch_id = $1 and date = $2", [branchId, date]);
    await query("delete from reservations where branch_id = $1 and guest_name = $2", [branchId, name]);
  }
});

test.describe("总部改门店时区", () => {
  test.use({ storageState: authFile("admin") });

  test("有预订的门店：先列出名单，仍然保存才改，下拉框停在新时区", async ({ page }) => {
    // 单独建一家店：改主门店的时区会影响别的用例。
    const slug = `e2e-tz-${Date.now() % 100000}`;
    const [{ id } = { id: 0 }] = await query<{ id: number }>("insert into branches (slug, name) values ($1, '{\"en\":\"E2E zone\"}') returning id", [slug]);
    const timezone = async () => (await query<{ timezone: string }>("select timezone from branches where id = $1", [id]))[0]!.timezone;
    try {
      await query(
        `insert into reservations (branch_id, guest_name, phone, party_size, start_at, end_at, locale, idempotency_key)
         values ($1, $2, '+6591234567', 2, now() + interval '20 days', now() + interval '20 days 1 hour', 'en', $2)`,
        [id, slug],
      );
      await page.goto(`/hq/branches/${id}`);
      const select = page.getByLabel(t("BranchForm.timezone"), { exact: true });
      await select.selectOption("Asia/Tokyo");
      await page.getByRole("button", { name: t("BranchForm.save"), exact: true }).click();

      const notice = page.getByRole("alert").filter({ hasText: t("AffectedBookings.body") });
      await expect(notice.getByText(slug, { exact: true })).toBeVisible();
      await expect(select).toHaveValue("Asia/Tokyo");
      expect(await timezone()).toBe("Asia/Singapore");

      await notice.getByRole("button", { name: t("AffectedBookings.confirm"), exact: true }).click();
      await expect(page.getByText(t("BranchForm.saved"), { exact: true })).toBeVisible();
      await expect(notice).toHaveCount(0);
      await expect(select).toHaveValue("Asia/Tokyo");
      expect(await timezone()).toBe("Asia/Tokyo");
    } finally {
      await query("delete from reservations where branch_id = $1", [id]);
      await query("delete from branches where id = $1", [id]);
    }
  });
});
