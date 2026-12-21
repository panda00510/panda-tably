import { expect, test } from "vitest";
import { cn } from "@/lib/utils";

// 冒烟：确认 Vitest 能解析 @/ 别名，且 cn 会合并冲突的 Tailwind 类。
test("cn merges conflicting tailwind classes", () => {
  expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
});
