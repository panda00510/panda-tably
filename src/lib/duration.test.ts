import { createTranslator } from "next-intl";
import { expect, test } from "vitest";
import en from "../../messages/en.json";
import zh from "../../messages/zh.json";
import { formatDuration } from "./duration";

test("durations read like people say them, in both languages", () => {
  const cases = [-5, 0, 45, 60, 192, 23 * 60 + 59, 24 * 60, 6906];
  const format = (locale: "en" | "zh", messages: typeof en) => cases.map((m) => formatDuration(createTranslator({ locale, messages, namespace: "Duration" }), m));
  expect(format("en", en)).toEqual(["0 min", "0 min", "45 min", "1 h", "3 h 12 min", "23 h 59 min", "1 d", "4 d 19 h"]);
  expect(format("zh", zh as typeof en)).toEqual(["0 分钟", "0 分钟", "45 分钟", "1 小时", "3 小时 12 分", "23 小时 59 分", "1 天", "4 天 19 小时"]);
});
