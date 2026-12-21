import { describe, expect, it } from "vitest";
import { collides, findFreeSpot, GRID_COLS, GRID_ROWS, inBounds, isFree, TABLE_SPAN } from "./layout";

describe("inBounds", () => {
  it("整张桌必须在图内", () => {
    expect(inBounds({ x: 0, y: 0 })).toBe(true);
    expect(inBounds({ x: GRID_COLS - TABLE_SPAN, y: GRID_ROWS - TABLE_SPAN })).toBe(true);
    expect(inBounds({ x: GRID_COLS - TABLE_SPAN + 1, y: 0 })).toBe(false);
    expect(inBounds({ x: 0, y: GRID_ROWS - TABLE_SPAN + 1 })).toBe(false);
    expect(inBounds({ x: -1, y: 0 })).toBe(false);
  });
  it("非整数、NaN 都不行", () => {
    expect(inBounds({ x: 1.5, y: 0 })).toBe(false);
    expect(inBounds({ x: NaN, y: 0 })).toBe(false);
    expect(inBounds({ x: 0, y: Infinity })).toBe(false);
  });
});

describe("collides", () => {
  it("同位置、错开一格都算重叠；边挨边不算", () => {
    expect(collides({ x: 4, y: 4 }, { x: 4, y: 4 })).toBe(true);
    expect(collides({ x: 4, y: 4 }, { x: 5, y: 5 })).toBe(true);
    expect(collides({ x: 4, y: 4 }, { x: 3, y: 5 })).toBe(true);
    expect(collides({ x: 4, y: 4 }, { x: 6, y: 4 })).toBe(false);
    expect(collides({ x: 4, y: 4 }, { x: 4, y: 2 })).toBe(false);
    expect(collides({ x: 4, y: 4 }, { x: 6, y: 6 })).toBe(false);
  });
});

describe("isFree / findFreeSpot", () => {
  it("空图放左上角", () => expect(findFreeSpot([])).toEqual({ x: 0, y: 0 }));
  it("按行往右排，跳过被压住的格子", () => {
    expect(findFreeSpot([{ x: 0, y: 0 }])).toEqual({ x: 2, y: 0 });
    expect(findFreeSpot([{ x: 1, y: 0 }])).toEqual({ x: 3, y: 0 }); // 错位摆放的桌也不会被压
  });
  it("一行排满后换行", () => {
    const row = Array.from({ length: GRID_COLS / TABLE_SPAN }, (_, i) => ({ x: i * TABLE_SPAN, y: 0 }));
    expect(findFreeSpot(row)).toEqual({ x: 0, y: 2 });
  });
  it("图满了返回 null", () => {
    const all: { x: number; y: number }[] = [];
    for (let y = 0; y < GRID_ROWS; y += TABLE_SPAN) for (let x = 0; x < GRID_COLS; x += TABLE_SPAN) all.push({ x, y });
    expect(findFreeSpot(all)).toBeNull();
    expect(isFree(all, { x: 0, y: 0 })).toBe(false);
  });
});
