import { describe, expect, test } from "vitest";
import { routing } from "@/i18n/routing";
import { renderMessage, TEMPLATE_NAMES } from "./templates";

const params = {
  guestName: "Alex",
  branchName: "Chinatown",
  startAt: "2026-12-18T11:00:00.000Z", // 新加坡 19:00
  timeZone: "Asia/Singapore",
  partySize: 4,
  publicCode: "0123456789abcdef01234567",
};

describe("renderMessage", () => {
  test("english and chinese both render, in the branch time zone", () => {
    const en = renderMessage("reservation_confirmed", "en", params);
    const zh = renderMessage("reservation_confirmed", "zh", params);
    expect(en).toContain("Alex");
    expect(en).toContain("confirmed");
    expect(en).toMatch(/7:00\s?pm/i);
    expect(zh).toContain("订座已确认");
    expect(zh).toContain("4位");
    expect(zh).toMatch(/19:00/);
    expect(en).not.toBe(zh);
  });

  test("the confirmation link is appended only when the backend knows its base URL (D19)", () => {
    const link = "https://tably.example.com/book/r/0123456789abcdef01234567";
    expect(renderMessage("reservation_confirmed", "en", params)).not.toContain("/book/r/");
    for (const l of routing.locales) expect(renderMessage("reservation_confirmed", l, { ...params, confirmUrl: link })).toContain(link);
  });

  test("the reschedule message links to the booking page too, when the base URL is known", () => {
    const link = "https://tably.example.com/book/r/0123456789abcdef01234567";
    expect(renderMessage("reservation_rescheduled", "en", params)).not.toContain("/book/r/");
    for (const l of routing.locales) expect(renderMessage("reservation_rescheduled", l, { ...params, confirmUrl: link })).toContain(link);
  });

  test("an unknown locale falls back to the default locale instead of failing", () => {
    expect(renderMessage("reservation_confirmed", "fr", params)).toBe(renderMessage("reservation_confirmed", routing.defaultLocale, params));
  });

  test("every template is defined for every enabled locale", () => {
    for (const t of TEMPLATE_NAMES) for (const l of routing.locales) expect(renderMessage(t, l, params).length).toBeGreaterThan(10);
  });
});
