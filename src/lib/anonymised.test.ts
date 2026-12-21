import { expect, test } from "vitest";
import { anonymisedPhone, isAnonymisedPhone } from "./anonymised";

test("tombstone phones are unique per member, recognisable, and never a sendable E.164 number", () => {
  expect(anonymisedPhone(12)).toBe("anon:12");
  expect(anonymisedPhone(12)).not.toBe(anonymisedPhone(13));
  expect(isAnonymisedPhone(anonymisedPhone(7))).toBe(true);
  expect(isAnonymisedPhone("+6591234567")).toBe(false);
  expect(/^\+[1-9]\d{7,14}$/.test(anonymisedPhone(123_456_789))).toBe(false);
});
