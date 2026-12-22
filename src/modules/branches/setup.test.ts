import { expect, test } from "vitest";
import { canBeBooked, SETUP_STEPS, setupProgress, type SetupFacts } from "./setup";

const none = Object.fromEntries(SETUP_STEPS.map((s) => [s, false])) as SetupFacts;

test("空门店：0 / 7，下一步是营业时间", () => {
  expect(setupProgress(none)).toMatchObject({ done: 0, total: 7, next: "hours" });
});

test("下一步是按顺序第一个没做的，跳着做也认", () => {
  const p = setupProgress({ ...none, hours: true, menu: true, tax: true });
  expect(p.done).toBe(3);
  expect(p.next).toBe("tables");
  expect(p.steps.map((s) => s.id)).toEqual([...SETUP_STEPS]);
});

test("全做完没有下一步", () => {
  expect(setupProgress(Object.fromEntries(SETUP_STEPS.map((s) => [s, true])) as SetupFacts)).toMatchObject({ done: 7, next: null });
});

test("能在线订座：要有营业时间（每周或特殊日期）和至少一张桌", () => {
  expect(canBeBooked({ weeklyPeriods: 0, openSpecialDates: 0, activeTables: 3 })).toBe(false);
  expect(canBeBooked({ weeklyPeriods: 5, openSpecialDates: 0, activeTables: 0 })).toBe(false);
  expect(canBeBooked({ weeklyPeriods: 5, openSpecialDates: 0, activeTables: 1 })).toBe(true);
  expect(canBeBooked({ weeklyPeriods: 0, openSpecialDates: 1, activeTables: 1 })).toBe(true);
});
