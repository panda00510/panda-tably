import { expect, test } from "vitest";
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "./theme";

// 内联脚本是函数转成的字符串：单独执行一次，确认它不依赖模块里的任何东西。
const run = (saved: string | null, systemDark: boolean) => {
  let dark: boolean | undefined;
  new Function("localStorage", "window", "document", THEME_INIT_SCRIPT)(
    { getItem: (key: string) => (key === THEME_STORAGE_KEY ? saved : null) },
    { matchMedia: () => ({ matches: systemDark }) },
    { documentElement: { classList: { toggle: (_: string, on: boolean) => (dark = on) } } },
  );
  return dark;
};

test("保存的设置优先，没存过看系统偏好", () => {
  expect(run("dark", false)).toBe(true);
  expect(run("light", true)).toBe(false);
  expect(run(null, true)).toBe(true);
  expect(run(null, false)).toBe(false);
});
