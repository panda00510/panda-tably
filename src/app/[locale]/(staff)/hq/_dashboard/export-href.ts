// 客户端也要用的导出常量和链接（export.ts 里有 CSV 拼装，只在服务端用，这里不依赖它）。
export const EXPORT_KINDS = ["daily", "branches", "ledger", "dishes"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** 当前范围的下载地址：预设用 range=…，自定义带 from / to（与看板地址栏同一套参数）。 */
export function exportHref(kind: ExportKind, range: { preset: string; from: string; to: string }): string {
  const q = new URLSearchParams({ kind, range: range.preset });
  if (range.preset === "custom") {
    q.set("from", range.from);
    q.set("to", range.to);
  }
  return `/hq/export?${q}`;
}
