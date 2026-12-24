import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { brandScope, localizedText, timestamps } from "@/lib/db/columns";
import { branches } from "@/modules/branches/schema";
import { GRID_COLS, GRID_ROWS, TABLE_SPAN } from "./layout";

/** 时间区间，半开 [start, end)。数据库里是 tstzrange，排他约束靠它判断重叠。 */
export type TimeRange = { start: Date; end: Date };

// pg 把 tstzrange 读成 `["2026-12-20 11:00:00+00","2026-12-20 13:00:00+00")` 这样的字符串。
const tstzrange = customType<{ data: TimeRange; driverData: string }>({
  dataType: () => "tstzrange",
  toDriver: ({ start, end }) => `[${start.toISOString()},${end.toISOString()})`,
  fromDriver: (value) => {
    const [start, end] = value
      .slice(1, -1)
      .split(",")
      .map((s) => new Date(s.replaceAll('"', "").replace(/([+-]\d\d)$/, "$1:00")));
    return { start: start!, end: end! };
  },
});

/** 区域（大厅、户外、包间…）。有桌台时不能删（外键 restrict）。 */
export const diningAreas = pgTable(
  "dining_areas",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    name: localizedText("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("dining_areas_branch_idx").on(t.branchId, t.sortOrder),
    // 给 tables 的复合外键用：保证桌台和它的区域属于同一家门店。
    unique("dining_areas_id_branch_uq").on(t.id, t.branchId),
  ],
);

/**
 * 桌台。不物理删除，只归档（is_active=false）：预订、桌台会话和历史账单还引用它。
 * 桌号只在「在用」的桌台里要求唯一，归档后桌号可以让给新桌。
 */
export const diningTables = pgTable(
  "dining_tables",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    areaId: integer("area_id").notNull(),
    code: text("code").notNull(), // 桌号，如 "A1"，不分语种
    capacityMin: integer("capacity_min").notNull().default(1),
    capacityMax: integer("capacity_max").notNull(),
    qrToken: text("qr_token").notNull(),
    // 在区域平面图上的位置（左上角格子，见 layout.ts）。两个都为空 = 没摆上图；归档的桌台不占位置。
    posX: integer("pos_x"),
    posY: integer("pos_y"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    foreignKey({ columns: [t.areaId, t.branchId], foreignColumns: [diningAreas.id, diningAreas.branchId], name: "dining_tables_area_branch_fk" }).onDelete("restrict"),
    uniqueIndex("dining_tables_qr_token_uq").on(t.qrToken),
    uniqueIndex("dining_tables_branch_code_uq").on(t.branchId, t.code).where(sql`${t.isActive}`),
    index("dining_tables_area_idx").on(t.areaId),
    check("dining_tables_capacity", sql`${t.capacityMin} >= 1 AND ${t.capacityMax} >= ${t.capacityMin}`),
    check(
      "dining_tables_pos_valid",
      sql`(${t.posX} IS NULL) = (${t.posY} IS NULL) AND (${t.posX} IS NULL OR (${t.posX} BETWEEN 0 AND ${sql.raw(String(GRID_COLS - TABLE_SPAN))} AND ${t.posY} BETWEEN 0 AND ${sql.raw(String(GRID_ROWS - TABLE_SPAN))}))`,
    ),
  ],
);

export const BLOCK_SOURCES = ["reservation", "walk_in"] as const;
export type BlockSource = (typeof BLOCK_SOURCES)[number];

/**
 * 桌台占用：某张桌在某个时段被预订或 walk-in 占住。防撞单靠数据库的排他约束
 * `table_blocks_no_overlap`（见迁移 0005，Drizzle 不能声明排他约束）：
 * 同一张桌上，active 的 block 时段不能重叠。释放（取消预订、结账）= active 置 false，保留历史。
 * ref_id 指向 reservations / table_sessions 的 id，那是别的模块的表，所以不建外键。
 */
export const tableBlocks = pgTable(
  "table_blocks",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    tableId: integer("table_id")
      .notNull()
      .references(() => diningTables.id, { onDelete: "restrict" }),
    during: tstzrange("during").notNull(),
    source: text("source").$type<BlockSource>().notNull(),
    refId: integer("ref_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("table_blocks_table_idx").on(t.tableId),
    // 订座页要连已释放的占用一起按时段查，排他约束的索引只含 active 的，用不上（一年 17 万行全表扫）。
    index("table_blocks_table_during_idx").using("gist", t.tableId, t.during),
    check("table_blocks_source_valid", sql`${t.source} IN ('reservation', 'walk_in')`),
    // 只接受有限的、非空的半开区间，排他约束的语义才清楚。
    check(
      "table_blocks_during_valid",
      sql`NOT isempty(${t.during}) AND NOT lower_inf(${t.during}) AND NOT upper_inf(${t.during}) AND lower_inc(${t.during}) AND NOT upper_inc(${t.during})`,
    ),
  ],
);
