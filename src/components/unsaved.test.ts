import { expect, test } from "vitest";
import { leavesPage } from "./unsaved";

const here = "http://localhost:3000/branch/1/settings/hours";
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const link = (href: string, over: Partial<{ target: string; download: boolean }> = {}) => ({ href, target: "", download: false, ...over });

test("换到别的页面（或别的查询参数）要先问", () => {
  expect(leavesPage(link("/branch/1"), here, click)).toBe(true);
  expect(leavesPage(link("?tab=2"), here, click)).toBe(true);
  expect(leavesPage(link("https://example.com/"), here, click)).toBe(true);
});

test("页面还在的情况不问：新标签页、下载、锚点、打电话、带修饰键的点击", () => {
  expect(leavesPage(link("/branch/1", { target: "_blank" }), here, click)).toBe(false);
  expect(leavesPage(link("/export.csv", { download: true }), here, click)).toBe(false);
  expect(leavesPage(link(`${here}#monday`), here, click)).toBe(false);
  expect(leavesPage(link("tel:+6561234567"), here, click)).toBe(false);
  expect(leavesPage(link("/branch/1"), here, { ...click, metaKey: true })).toBe(false);
  expect(leavesPage(link("/branch/1"), here, { ...click, button: 1 })).toBe(false);
  expect(leavesPage(link("/branch/1"), here, { ...click, defaultPrevented: true })).toBe(false);
});
