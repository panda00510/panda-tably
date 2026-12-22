import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

// 从 globals.css 的 :root 和 .dark 读出 token，按 WCAG 2.x 校验亮/暗两套主题的文字/背景对比度、sRGB 色域和桌态色相间隔。
const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

function parseBlock(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`区块 ${selector} 不存在`);
  const end = css.indexOf("}", start);
  const block = css.slice(start, end);
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function makeHelpers(raw: Record<string, string>) {
  function resolve(name: string): string {
    const v = raw[name];
    if (!v) throw new Error(`token --${name} 不存在`);
    const ref = v.match(/^var\(--([\w-]+)\)$/);
    return ref ? resolve(ref[1]!) : v;
  }

  /** oklch → 线性 sRGB（Björn Ottosson 的 OKLab 公式）。 */
  function linearRgb(name: string): [number, number, number] {
    const m = resolve(name).match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/);
    if (!m) throw new Error(`--${name} 不是 oklch(L C H)：${resolve(name)}`);
    const [L, C, h] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180];
    const a = C * Math.cos(h);
    const b = C * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
    ];
  }

  const luminance = (name: string) => {
    const [r, g, b] = linearRgb(name).map((c) => Math.min(1, Math.max(0, c))) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const contrast = (fg: string, bg: string) => {
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };

  return { raw, resolve, linearRgb, contrast };
}

// 正文级文字必须 ≥ 4.5:1。
const textPairs: [fg: string, bg: string][] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "background"],
  ["muted-foreground", "muted"],
  ["primary-foreground", "primary"],
  ["primary", "background"], // 链接、描边按钮里的品牌色文字
  ["brand", "brand-soft"], // 「营业中」徽章
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["destructive", "background"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["muted-foreground", "card"],
  ["muted-foreground", "brand-soft"],
  ["muted-foreground", "sidebar"],
  ["destructive", "card"],
  ["brand", "card"],
  ...(["reserved", "dining", "cleaning"] as const).flatMap((s): [string, string][] => [
    ["muted-foreground", `status-${s}-soft`], // 桌卡里的第二行
    ["destructive", `status-${s}-soft`], // 桌卡里的急事提示
  ]),
  ...(["free", "reserved", "dining", "cleaning"] as const).map(
    (s) => [`status-${s}-foreground`, `status-${s}-soft`] as [string, string],
  ),
];

describe.each([
  ["light", ":root"],
  ["dark", ".dark"],
])("design tokens (%s)", (_label, selector) => {
  const { raw, resolve, linearRgb, contrast } = makeHelpers(parseBlock(selector));

  test.each(textPairs)("--%s on --%s meets WCAG AA (4.5:1)", (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  test("every oklch color is inside the sRGB gamut", () => {
    const outOfGamut = Object.entries(raw)
      .filter(([, v]) => v.startsWith("oklch("))
      .filter(([k]) => linearRgb(k).some((c) => c < -0.001 || c > 1.001))
      .map(([k]) => k);
    expect(outOfGamut).toEqual([]);
  });

  test("the four table states are visually distinct from each other and from the brand", () => {
    const solids = ["brand", "status-reserved", "status-dining", "status-cleaning"];
    const hue = (n: string) => Number(resolve(n).match(/([\d.]+)\)$/)![1]);
    for (const [i, a] of solids.entries())
      for (const b of solids.slice(i + 1)) {
        const d = Math.abs(hue(a) - hue(b)) % 360;
        expect(Math.min(d, 360 - d), `${a} vs ${b}`).toBeGreaterThanOrEqual(40);
      }
  });
});
