import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, smallint, text } from "drizzle-orm/pg-core";
import { brandScope, localizedText, timestamps } from "@/lib/db/columns";
import { branches } from "@/modules/branches/schema";
import type { OptionGroup } from "./options";
import type { Allergen, DietTag, SpiceLevel } from "./tags";

/** 品牌菜单分类。有菜品时不能删（外键 restrict）。 */
export const menuCategories = pgTable(
  "menu_categories",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    name: localizedText("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [index("menu_categories_brand_idx").on(t.brandId, t.sortOrder)],
);

/**
 * 品牌菜品。下架用 is_active=false（归档），不物理删除：购物车和历史订单还引用它。
 * 选项组存 jsonb（见 options.ts）：总是和菜品一起编辑、一起读，订单里另存快照，不需要单独的表。
 */
export const menuItems = pgTable(
  "menu_items",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    categoryId: integer("category_id")
      .notNull()
      .references(() => menuCategories.id, { onDelete: "restrict" }),
    name: localizedText("name").notNull(),
    description: localizedText("description").notNull().default({}),
    priceCents: integer("price_cents").notNull(),
    imageUrl: text("image_url"),
    optionGroups: jsonb("option_groups").$type<OptionGroup[]>().notNull().default([]),
    isActive: boolean("is_active").notNull().default(true),
    /** null = 未说明（见 tags.ts）。 */
    spiceLevel: smallint("spice_level").$type<SpiceLevel>(),
    tags: text("tags").array().$type<DietTag[]>().notNull().default([]),
    allergens: text("allergens").array().$type<Allergen[]>().notNull().default([]),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("menu_items_category_idx").on(t.categoryId, t.sortOrder),
    check("menu_items_price_nonneg", sql`${t.priceCents} >= 0`),
    check("menu_items_spice_range", sql`${t.spiceLevel} IS NULL OR ${t.spiceLevel} BETWEEN 0 AND 3`),
  ],
);

/**
 * 分店对某道菜的设置。没有这一行 = 默认：上架、未估清、按总部价。
 * 所以总部新增菜品后各分店自动可售，不用给每家店补行。
 */
export const branchMenuItems = pgTable(
  "branch_menu_items",
  {
    ...brandScope,
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    soldOut: boolean("sold_out").notNull().default(false),
    priceOverrideCents: integer("price_override_cents"),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.branchId, t.itemId] }),
    check("branch_menu_items_price_nonneg", sql`${t.priceOverrideCents} IS NULL OR ${t.priceOverrideCents} >= 0`),
  ],
);
