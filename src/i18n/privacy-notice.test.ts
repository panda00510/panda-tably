import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { routing } from "./routing";

// 守门（M6.3，PDPA）：订座表单的告知行和匿名化面板的文案在每个语种里都在，且告知行写明了保留期（24 个月）。
const load = (locale: string) => JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), "utf8"));

test.each(routing.locales)("messages/%s.json has the booking privacy notice with purpose and the 24-month retention", (locale) => {
  const m = load(locale);
  const notice = m.Booking?.privacy;
  expect(typeof notice).toBe("string");
  expect(notice.trim().length).toBeGreaterThan(10);
  expect(notice).toContain("24");
  expect(notice).not.toMatch(/https?:|www\./); // 不带链接
});

test.each(routing.locales)("messages/%s.json has the anonymise panel and member badge texts", (locale) => {
  const m = load(locale);
  for (const k of ["button", "title", "body", "removed1", "removed2", "removed3", "kept1", "kept2", "irreversible", "confirm", "cancel", "done", "close"]) {
    expect(typeof m.Privacy?.[k], `Privacy.${k}`).toBe("string");
  }
  for (const k of ["live_bookings", "forbidden", "not_found", "failed"]) expect(typeof m.Privacy?.errors?.[k], `Privacy.errors.${k}`).toBe("string");
  for (const k of ["anonymised", "anonymisedMember", "anonymisedNote"]) expect(typeof m.Members?.[k], `Members.${k}`).toBe("string");
});
