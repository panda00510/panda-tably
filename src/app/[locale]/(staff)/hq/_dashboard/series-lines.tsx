import { cn } from "@/lib/utils";
import { seriesColor, type Series } from "./branch-series";

export type Line = { key: string; slot: Series["slot"]; values: number[] };

/**
 * 「按门店」折线：每条 2px 线、圆角连接，颜色来自 --series-N token（globals.css）。
 * SVG 铺满绘图区（preserveAspectRatio="none" + non-scaling-stroke，线宽不随拉伸变化）；
 * 圆点是普通元素（SVG 被拉伸时圆会变椭圆）：悬停 / 聚焦时在当天的位置标出每条线，只有一天时一直显示。
 */
export function SeriesLines({ lines, top, active }: { lines: Line[]; top: number; active: number | null }) {
  const n = lines[0]?.values.length ?? 0;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const y = (v: number) => 100 - (v / top) * 100;
  const dotAt = n === 1 ? 0 : active;

  return (
    <>
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
        {lines.map((l) => (
          <polyline
            key={l.key}
            points={l.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
            fill="none"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className={cn("transition-opacity", active !== null && "opacity-80")}
            style={{ stroke: seriesColor(l) }}
          />
        ))}
      </svg>
      {active !== null && n > 1 && <div aria-hidden className="pointer-events-none absolute inset-y-0 border-l border-foreground/20" style={{ left: `${x(active)}%` }} />}
      {dotAt !== null &&
        lines.map((l) => (
          <span
            key={l.key}
            aria-hidden
            className="pointer-events-none absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 ring-card"
            style={{ left: `${x(dotAt)}%`, bottom: `${(l.values[dotAt]! / top) * 100}%`, backgroundColor: seriesColor(l) }}
          />
        ))}
    </>
  );
}
