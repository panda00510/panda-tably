import { readdirSync } from "node:fs";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// 业务模块目录名，读文件系统得到，新增模块无需改这里。
const modules = readdirSync(new URL("./src/modules", import.meta.url), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

// 每个模块两个出口：@/modules/<name>（逻辑：service、权限、类型）和 @/modules/<name>/components（界面）。
// 分开是为了让 proxy、脚本、测试导入逻辑时不把只能在页面里运行的 UI 代码带进去。
const deepImport = {
  regex: "^@/modules/[^/]+/(?!components$).+",
  message: "跨模块只能从模块出口导入：\"@/modules/<name>\"（逻辑）或 \"@/modules/<name>/components\"（界面）",
};

// 禁止在类名里硬编码颜色：任意值（bg-[#fff]、text-[oklch(...)]）和 Tailwind 调色板（bg-zinc-50、text-white）。
// 一律用 globals.css 里的语义 token（bg-primary、text-muted-foreground、bg-status-dining-soft…）。
const palette =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white";
const colorUtility =
  "(?:bg|text|border|border-[trblxy]|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|placeholder|caret|shadow)";
const hardcodedColor = `(?:^|[\\s:])${colorUtility}-(?:\\[(?:#|rgb|hsl|oklch|color)|(?:${palette})(?:-\\d+)?(?![\\w-]))`;
const noHardcodedColor = [
  "error",
  ...["Literal[value", "TemplateElement[value.raw"].map((sel) => ({
    selector: `${sel}=/${hardcodedColor}/]`,
    message: "不要硬编码颜色，请用 globals.css 里的语义 token（如 bg-primary、text-muted-foreground）。",
  })),
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "no-restricted-imports": ["error", { patterns: [deepImport] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    // shadcn 生成的组件是第三方代码（遮罩层会用 bg-black/10 之类），不改它们。
    ignores: ["src/components/ui/**"],
    rules: { "no-restricted-syntax": noHardcodedColor },
  },
  // 模块内部禁止用相对路径摸进兄弟模块（../reservation/service 之类）。
  modules.length > 0 && {
    files: ["src/modules/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            deepImport,
            {
              regex: `^(\\.\\./)+(${modules.join("|")})(/|$)`,
              message: "跨模块请用 \"@/modules/<name>\" 导入，不要相对路径。",
            },
          ],
        },
      ],
    },
  },
  // 唯一例外：schema.ts 之间可以互相导入，只为声明跨模块外键（references）。查询和写入仍必须走对方 service。
  {
    files: ["src/modules/*/schema.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@/modules/[^/]+/(?!schema$).+",
              message: "schema.ts 只能导入其他模块的 schema（用于外键），其余一律走模块出口。",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "playwright-report/**", "e2e-results/**", ".local/**", ".claude/**"]), // e2e 产物（失败时带打包过的 trace 查看器）和 pnpm local 的构建
].filter(Boolean));

export default eslintConfig;
