import { expect, test } from "vitest";
import { TEMPLATE_NAMES } from "./templates";
import { canSendWhatsApp } from "./worker";

const base = { WHATSAPP_API_VERSION: "v27.0", WHATSAPP_LANGUAGE_EN: "en", WHATSAPP_LANGUAGE_ZH: "zh_CN" };
const creds = { ...base, WHATSAPP_ACCESS_TOKEN: "token", WHATSAPP_PHONE_NUMBER_ID: "123" };

test("off without credentials, even when a template name is set", () => {
  const env = { ...base, WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED: "booking_ok" };
  for (const t of TEMPLATE_NAMES) expect(canSendWhatsApp(t, env)).toBe(false);
});

test("on only for the notification types that have a template", () => {
  const env = { ...creds, WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED: "booking_ok" };
  expect(canSendWhatsApp("reservation_confirmed", env)).toBe(true);
  expect(canSendWhatsApp("reservation_rescheduled", env)).toBe(false);
  expect(canSendWhatsApp("reservation_cancelled", env)).toBe(false);
});
