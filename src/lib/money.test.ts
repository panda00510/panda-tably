import { expect, test } from "vitest";
import { centsToInput, parsePriceInput } from "./money";

test.each([
  ["6.80", 680],
  ["6.8", 680],
  [" 6 ", 600],
  ["0", 0],
  ["0.05", 5],
  ["1234567.99", 123456799],
  ["", null],
  ["6.805", null],
  ["-1", null],
  ["1,000", null],
  ["6.", null],
  [".5", null],
  ["abc", null],
])("parsePriceInput(%j) = %j", (input, cents) => {
  expect(parsePriceInput(input)).toBe(cents);
});

test("round-trips through the input format without float drift", () => {
  for (const cents of [0, 5, 10, 199, 680, 1999, 123456799]) expect(parsePriceInput(centsToInput(cents))).toBe(cents);
});
