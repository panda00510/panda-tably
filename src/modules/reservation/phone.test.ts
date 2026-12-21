import { describe, expect, test } from "vitest";
import { normalizePhone } from "./phone";

describe("normalizePhone", () => {
  test.each([
    ["9123 4567", "+6591234567"],
    ["+65 9123-4567", "+6591234567"],
    ["(65) 9123 4567", "+6591234567"],
    ["6591234567", "+6591234567"],
    ["0065 9123 4567", "+6591234567"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("%s -> %s", (raw, out) => expect(normalizePhone(raw)).toBe(out));

  test.each(["", "abc", "12345", "91234567890123456", "+0123456789", "7123 4567", "<script>"])("rejects %j", (raw) =>
    expect(normalizePhone(raw)).toBeNull(),
  );
});
