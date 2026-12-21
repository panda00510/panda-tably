"use client";

import { LocateFixed, Users, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { seatsLabel } from "../board";
import { GRID_COLS, GRID_ROWS, inBounds, isFree, TABLE_SPAN, type Cell } from "../layout";

/** 基准格子边长（px），按缩放档位等比放大/缩小，保持线条与文字锐利不发糊。 */
const BASE_CELL = 32;
const BASE_INSET = 3;
const ZOOM_STEPS = [0.75, 1, 1.25, 1.5] as const;

export type PlanTable = { id: number; code: string; capacityMin: number; capacityMax: number; x: number; y: number };

const ARROWS: Record<string, Cell> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export { seatsLabel };

type Drag = Cell & {
  id: number;
  ok: boolean;
  /** 指针相对起点的实时像素偏移，用于平滑跟手拖拽。 */
  offsetX: number;
  offsetY: number;
};

/**
 * 区域平面图：支持多档缩放、流畅跟手拖拽、落点虚影预览、以及与邻桌对齐时的智能辅助线。
 * 压住别的桌或出界时落点显示红框，松手后退回原位。
 * 键盘：Tab 聚焦到桌子，方向键移动一格，Enter / 空格选中。移动由上层负责保存（乐观更新 + 失败回滚）。
 */
export function FloorPlan({
  tables,
  selectedId,
  onSelect,
  onMove,
}: {
  tables: PlanTable[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onMove: (id: number, x: number, y: number) => void;
}) {
  const t = useTranslations("TablesEditor");
  const [zoomIndex, setZoomIndex] = useState(1); // 默认 100%
  const [drag, setDrag] = useState<Drag | null>(null);
  // 一次拖拽的过程数据放 ref：指针事件很密，松手时读最新落点。
  const gesture = useRef<{ id: number; startX: number; startY: number; from: Cell; to: Cell; ok: boolean; moved: boolean } | null>(null);

  const zoom = ZOOM_STEPS[zoomIndex]!;
  const cell = Math.round(BASE_CELL * zoom);
  const inset = Math.max(2, Math.round(BASE_INSET * zoom));
  const canvasW = GRID_COLS * cell;
  const canvasH = GRID_ROWS * cell;
  const tileSize = TABLE_SPAN * cell - inset * 2;

  const others = (id: number) => tables.filter((x) => x.id !== id);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>, table: PlanTable) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = { x: table.x, y: table.y };
    gesture.current = { id: table.id, startX: e.clientX, startY: e.clientY, from, to: from, ok: true, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.moved && Math.hypot(dx, dy) < 4) return; // 手抖不算拖拽，留给点击
    g.moved = true;
    g.to = {
      x: clamp(Math.round(g.from.x + dx / cell), 0, GRID_COLS - TABLE_SPAN),
      y: clamp(Math.round(g.from.y + dy / cell), 0, GRID_ROWS - TABLE_SPAN),
    };
    g.ok = isFree(others(g.id), g.to);
    // 限制跟手浮层不拖出画布外，提供柔和的边界阻尼感
    const minDx = -g.from.x * cell;
    const maxDx = (GRID_COLS - TABLE_SPAN - g.from.x) * cell;
    const minDy = -g.from.y * cell;
    const maxDy = (GRID_ROWS - TABLE_SPAN - g.from.y) * cell;
    setDrag({
      id: g.id,
      ...g.to,
      ok: g.ok,
      offsetX: clamp(dx, minDx, maxDx),
      offsetY: clamp(dy, minDy, maxDy),
    });
  };

  const endGesture = (commit: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    setDrag(null);
    if (!g?.moved) return;
    onSelect(g.id);
    if (!commit) return;
    if (!g.ok) toast.error(t("errors.spotTaken"), { id: "plan-blocked" });
    else if (g.to.x !== g.from.x || g.to.y !== g.from.y) onMove(g.id, g.to.x, g.to.y);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, table: PlanTable) => {
    const step = ARROWS[e.key];
    if (!step) return;
    e.preventDefault(); // 方向键不要同时滚动页面
    const to = { x: table.x + step.x, y: table.y + step.y };
    if (!inBounds(to)) return;
    if (!isFree(others(table.id), to)) toast.error(t("errors.spotTaken"), { id: "plan-blocked" });
    else onMove(table.id, to.x, to.y);
  };

  // 智能对齐辅助线：当前落点与任意其它桌同列或同行时亮起
  const otherTables = drag ? others(drag.id) : [];
  const alignedX = drag ? otherTables.some((o) => o.x === drag.x) : false;
  const alignedY = drag ? otherTables.some((o) => o.y === drag.y) : false;

  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-xs">
      {/* 顶部微工具栏：缩放控制 + 拖拽实时坐标 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/35 px-3 py-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-lg"
            aria-label={t("zoomOut")}
            disabled={zoomIndex === 0}
            onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
          >
            <ZoomOut className="size-4" />
          </Button>
          <button
            type="button"
            onClick={() => setZoomIndex(1)}
            aria-label={t("zoomReset")}
            title={t("zoomReset")}
            className="h-8 min-w-13 rounded-lg px-2 text-xs font-medium text-muted-foreground tabular-nums transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {Math.round(zoom * 100)}%
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-lg"
            aria-label={t("zoomIn")}
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            onClick={() => setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
          >
            <ZoomIn className="size-4" />
          </Button>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {drag ? (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium",
                drag.ok ? "bg-brand-soft text-brand" : "bg-destructive/15 text-destructive",
              )}
            >
              <LocateFixed aria-hidden className="size-3" />
              {t("coordinates", { column: drag.x + 1, row: drag.y + 1 })}
            </span>
          ) : (
            <span className="px-1">{GRID_COLS} × {GRID_ROWS}</span>
          )}
        </div>
      </div>

      <div className="overflow-auto bg-muted/25">
        <div
          role="group"
          aria-label={t("planLabel")}
          className="relative"
          style={{
            width: canvasW,
            height: canvasH,
            backgroundImage:
              "linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
            backgroundSize: `${cell}px ${cell}px`,
          }}
        >
          {/* 智能对齐辅助线 */}
          {drag && alignedX && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 z-10 border-l border-dashed border-primary/80"
              style={{ left: (drag.x + TABLE_SPAN / 2) * cell }}
            />
          )}
          {drag && alignedY && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-primary/80"
              style={{ top: (drag.y + TABLE_SPAN / 2) * cell }}
            />
          )}

          {/* 拖拽时的吸附落点虚影 */}
          {drag && (
            <div
              aria-hidden
              style={{
                left: drag.x * cell + inset,
                top: drag.y * cell + inset,
                width: tileSize,
                height: tileSize,
              }}
              className={cn(
                "pointer-events-none absolute z-10 rounded-xl border-2 border-dashed transition-[left,top] duration-100 motion-reduce:transition-none",
                drag.ok ? "border-primary/70 bg-brand-soft/65" : "border-destructive bg-destructive/15",
              )}
            />
          )}

          {tables.map((table) => {
            const dragging = drag?.id === table.id;
            const at = dragging ? drag : table;
            const selected = selectedId === table.id;
            return (
              <button
                key={table.id}
                type="button"
                aria-pressed={selected}
                aria-label={t("tableLabel", { code: table.code, seats: seatsLabel(table), column: at.x + 1, row: at.y + 1 })}
                title={table.code}
                onClick={() => onSelect(table.id)}
                onPointerDown={(e) => onPointerDown(e, table)}
                onPointerMove={onPointerMove}
                onPointerUp={() => endGesture(true)}
                onPointerCancel={() => endGesture(false)}
                onKeyDown={(e) => onKeyDown(e, table)}
                style={{
                  left: table.x * cell + inset,
                  top: table.y * cell + inset,
                  width: tileSize,
                  height: tileSize,
                  transform: dragging ? `translate3d(${drag.offsetX}px, ${drag.offsetY}px, 0) scale(1.04)` : undefined,
                }}
                className={cn(
                  "absolute flex touch-none cursor-grab flex-col items-center justify-center gap-0.5 rounded-xl border bg-card px-1 shadow-xs outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  !dragging && "transition-[left,top,transform,box-shadow] duration-150 ease-out hover:border-primary/45 hover:shadow-sm motion-reduce:transition-none",
                  selected && "border-primary bg-brand-soft ring-2 ring-primary/60",
                  dragging && "z-20 cursor-grabbing shadow-lg ring-2 ring-primary/50",
                  dragging && !drag.ok && "border-destructive bg-destructive/10 ring-2 ring-destructive",
                )}
              >
                <span className={cn("max-w-full truncate leading-none font-semibold", zoom < 1 ? "text-xs" : "text-sm")}>{table.code}</span>
                <span className={cn("flex items-center gap-0.5 leading-none text-muted-foreground tabular-nums", zoom < 1 ? "text-[10px]" : "text-xs")}>
                  <Users aria-hidden className={zoom < 1 ? "size-2.5" : "size-3"} />
                  {seatsLabel(table)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
