import { expect, test } from "vitest";
import { clientIp } from "./client-ip";

test("takes the hop written by the closest proxy, so a client-supplied prefix is ignored", () => {
  expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  expect(clientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
  expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 203.0.113.7:51234" }))).toBe("203.0.113.7"); // IIS ARR
  expect(clientIp(new Headers({ "x-forwarded-for": "[2001:db8::1]:443" }))).toBe("[2001:db8::1]");
  expect(clientIp(new Headers({ "x-forwarded-for": "2001:db8::1" }))).toBe("2001:db8::1");
  expect(clientIp(new Headers({ "x-real-ip": "203.0.113.8" }))).toBe("203.0.113.8");
  expect(clientIp(new Headers())).toBeUndefined();
});
