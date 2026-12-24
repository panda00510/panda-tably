"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { isUrgent, tableAttention } from "../attention";
import type { Floor, FloorTable } from "../board";
import { TABLE_SPAN } from "../layout";
import { AttentionIcon, statusClass, useAttentionText } from "./table-card";

const MIN_CELL = 30;

/**
 * 看板的平面图视图：用桌台编辑器里摆好的坐标，颜色和列表一致，点一张桌打开同一个面板。
 * 按实际用到的范围裁切后整体缩放，格子在 30–44px 之间（桌子 2×2 格，至少 56px 见方）；更窄时横向滑动。
 * 一张桌都没摆的区域不画图（不堆成一团），直接说明并按卡片列出；部分没摆的单独列在图下面。
 */
export function FloorMap({
  floor,
  visible,
  onOpen,
  renderCards,
}: {
  floor: Floor;
  /** 当前筛选命中的桌：没命中的在图上变淡（位置不能跳），列表里不显示。 */
  visible: Set<number>;
  onOpen: (table: FloorTable) => void;
  renderCards: (tables: FloorTable[]) => ReactNode;
}) {
  const t = useTranslations("FloorBoard");
  const locale = useLocale() as Locale;
  return floor.areas.map((area) => {
    const name = localize(area.name, locale);
    const tables = floor.tables.filter((x) => x.areaId === area.id);
    const placed = tables.filter((x) => x.posX !== null && x.posY !== null);
    const unplaced = tables.filter((x) => (x.posX === null || x.posY === null) && visible.has(x.id));
    const cols = Math.max(0, ...placed.map((x) => x.posX! + TABLE_SPAN));
    const rows = Math.max(0, ...placed.map((x) => x.posY! + TABLE_SPAN));
    return (
      <section key={area.id} aria-labelledby={`floor-area-${area.id}`} className="space-y-2">
        <h2 id={`floor-area-${area.id}`} className="text-sm font-semibold">
          {name}
        </h2>
        {placed.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">{t("noLayout", { area: name })}</p>
        ) : (
          <>
            {/* ponytail: 按手机宽度估算要不要提示，不去量 DOM；340 = 375px 手机上图框能放下的宽度。 */}
            {cols * MIN_CELL > 340 && <p className="text-xs text-muted-foreground sm:hidden">{t("panHint")}</p>}
            <div className="overflow-x-auto rounded-2xl border bg-muted/30 p-1">
              <ul className="relative mx-auto w-full" style={{ aspectRatio: `${cols} / ${rows}`, minWidth: cols * MIN_CELL, maxWidth: cols * 44 }}>
                {placed.map((table) => (
                  <li
                    key={table.id}
                    className="absolute p-0.5"
                    style={{ left: `${(table.posX! / cols) * 100}%`, top: `${(table.posY! / rows) * 100}%`, width: `${(TABLE_SPAN / cols) * 100}%`, height: `${(TABLE_SPAN / rows) * 100}%` }}
                  >
                    <Tile table={table} now={floor.now} dimmed={!visible.has(table.id)} onOpen={() => onOpen(table)} />
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
        {unplaced.length > 0 && (
          <>
            {placed.length > 0 && <p className="text-xs text-muted-foreground">{t("unplaced")}</p>}
            {renderCards(unplaced)}
          </>
        )}
      </section>
    );
  });
}

function Tile({ table, now, dimmed, onOpen }: { table: FloorTable; now: number; dimmed: boolean; onOpen: () => void }) {
  const ts = useTranslations("TableStatus");
  const td = useTranslations("Duration");
  const format = useFormatter();
  const attentionText = useAttentionText();
  const [attention] = tableAttention(table, now);
  const urgent = attention !== undefined && isUrgent(attention);
  const since = table.state === "cleaning" ? table.session?.closedAt : table.state === "dining" ? table.session?.openedAt : null;
  const info =
    since != null
      ? formatDuration(td, (now - since) / 60_000)
      : table.state === "reserved" && table.nextReservationAt !== null
        ? format.dateTime(new Date(table.nextReservationAt), "clock")
        : ts(table.state);
  return (
    <button
      id={`table-${table.id}`}
      type="button"
      onClick={onOpen}
      // 名字以看得见的两样开头（桌号 + 下面那行字），语音控制照着念就能点到。
      aria-label={[...new Set([table.code, urgent ? attentionText(attention) : info, ts(table.state), info, attention && attentionText(attention)])].filter(Boolean).join(", ")}
      className={cn(
        "flex size-full min-h-11 min-w-11 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-lg border-2 px-0.5 shadow-xs outline-none focus-visible:ring-3 focus-visible:ring-ring",
        statusClass[table.state].card,
        table.state === "free" && "border-dashed",
        urgent && "border-destructive ring-2 ring-destructive",
        dimmed && "opacity-35",
      )}
    >
      <span className="max-w-full truncate text-sm leading-tight font-semibold tabular-nums">{table.code}</span>
      {/* 两行之间的空格在版面上不占地方，但没有它读屏和语音控制读到的是「A148 分钟」 */}{" "}
      {/* 急事写原因；其余保留时长，前面加图标 */}
      <span className={cn("line-clamp-2 max-w-full text-center text-[0.6875rem] leading-tight tabular-nums", urgent ? "font-semibold text-destructive" : attention ? "text-foreground" : "text-muted-foreground")}>
        {attention && <AttentionIcon attention={attention} className="mr-0.5 inline size-3 align-[-2px]" />}
        {urgent ? attentionText(attention) : info}
      </span>
    </button>
  );
}
