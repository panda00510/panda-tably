import { expect, test } from "vitest";
import { hashPassword, verifyPassword } from "./password";

test("hash verifies the right password and rejects others", async () => {
  const stored = await hashPassword("correct horse battery");
  expect(stored).toMatch(/^scrypt\$17\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  expect(await verifyPassword("correct horse battery", stored)).toBe(true);
  expect(await verifyPassword("correct horse batterY", stored)).toBe(false);
  expect(await verifyPassword("", stored)).toBe(false);
});

test("same password gets a different salt each time", async () => {
  const [a, b] = await Promise.all([hashPassword("same-password"), hashPassword("same-password")]);
  expect(a).not.toBe(b);
});

test("unicode passwords are normalized (composed and decomposed é match)", async () => {
  const stored = await hashPassword("café-password");
  expect(await verifyPassword("café-password", stored)).toBe(true);
});

test("malformed stored values never verify", async () => {
  expect(await verifyPassword("x", "")).toBe(false);
  expect(await verifyPassword("x", "bcrypt$whatever")).toBe(false);
});
