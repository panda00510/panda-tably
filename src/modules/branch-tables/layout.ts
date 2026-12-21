// 桌台在区域平面图上的摆位规则（纯函数，服务端校验和界面拖拽共用）。
// 平面图是 GRID_COLS × GRID_ROWS 的格子，一张桌占 TABLE_SPAN × TABLE_SPAN 格，左上角格子的坐标就是 (x, y)。
// 区域之间互不影响：每个区域一张自己的图。

export const GRID_COLS = 20;
export const GRID_ROWS = 12;
export const TABLE_SPAN = 2;

export type Cell = { x: number; y: number };

/** 整张桌都落在图内（坐标必须是整数）。 */
export const inBounds = ({ x, y }: Cell) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x + TABLE_SPAN <= GRID_COLS && y + TABLE_SPAN <= GRID_ROWS;

/** 两张桌的占位有重叠（只是边挨着不算）。 */
export const collides = (a: Cell, b: Cell) => Math.abs(a.x - b.x) < TABLE_SPAN && Math.abs(a.y - b.y) < TABLE_SPAN;

/** 在图内，并且不压住 taken 里任何一张桌。 */
export const isFree = (taken: readonly Cell[], at: Cell) => inBounds(at) && !taken.some((t) => collides(t, at));

/** 从左上角按行扫描，第一个放得下的位置；图满了返回 null。 */
export function findFreeSpot(taken: readonly Cell[]): Cell | null {
  for (let y = 0; y + TABLE_SPAN <= GRID_ROWS; y++)
    for (let x = 0; x + TABLE_SPAN <= GRID_COLS; x++) if (isFree(taken, { x, y })) return { x, y };
  return null;
}
