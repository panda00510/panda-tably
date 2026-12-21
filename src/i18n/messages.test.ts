import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { routing } from "./routing";

// 守门：每个启用语种的 messages 文件都必须存在，且键与 en.json 完全一致（不多不少）。
const load = (locale: string) =>
  JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), "utf8"));

const keys = (obj: Record<string, unknown>, prefix = ""): string[] =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
  );

const reference = keys(load(routing.defaultLocale)).sort();

test.each(routing.locales)("messages/%s.json has exactly the same keys as the default locale", (locale) => {
  const own = keys(load(locale)).sort();
  expect({ missing: reference.filter((k) => !own.includes(k)), extra: own.filter((k) => !reference.includes(k)) }).toEqual({
    missing: [],
    extra: [],
  });
});

// 守门：同一个键在各语种里用到的占位符（{name}）和富文本标签（<call>…</call>）必须一致；不能是空字符串。
// 译文漏掉 {count} 或多出 {nmae} 之类的笔误，运行时才会报错 / 显示原样花括号，这里提前拦住。
const entries = (obj: Record<string, unknown>, prefix = ""): [string, string][] =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? entries(v as Record<string, unknown>, `${prefix}${k}.`) : [[`${prefix}${k}`, String(v)] as [string, string]],
  );
// 先去掉 plural / select 的分支正文（one {# item}、=0 {…}），免得把分支里的字当成参数名。
const placeholders = (s: string) => {
  const bare = s.replace(/(?:=\d+|zero|one|two|few|many|other)\s*\{[^{}]*\}/g, "");
  return [...new Set([...bare.matchAll(/\{\s*([A-Za-z_]\w*)/g)].map((m) => m[1]!).concat([...bare.matchAll(/<(\w+)>/g)].map((m) => `<${m[1]}>`)))].sort();
};

const referenceEntries = new Map(entries(load(routing.defaultLocale)));

test.each(routing.locales)("messages/%s.json: placeholders match the default locale and no value is empty", (locale) => {
  const own = entries(load(locale));
  expect(own.filter(([, v]) => v.trim() === "").map(([k]) => k)).toEqual([]);
  const mismatched = own.filter(([k, v]) => {
    const ref = referenceEntries.get(k);
    return ref !== undefined && placeholders(ref).join(",") !== placeholders(v).join(",");
  });
  expect(mismatched.map(([k]) => k)).toEqual([]);
});
