import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { diningTables } from "./schema";

/** 各店在用桌台数（翻台率的分母）。没有在用桌台的门店不在结果里。注意是「现在」的桌数，桌台改动没有历史。 */
export async function countActiveTablesByBranch(): Promise<Map<number, number>> {
  const rows = await db
    .select({ branchId: diningTables.branchId, tables: sql<number>`count(*)::int` })
    .from(diningTables)
    .where(and(eq(diningTables.brandId, CURRENT_BRAND_ID), eq(diningTables.isActive, true)))
    .groupBy(diningTables.branchId);
  return new Map(rows.map((r) => [r.branchId, r.tables]));
}
