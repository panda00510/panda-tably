import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { branchSetup } from "./schema";

// 清单里推不出来、只能记下来的几件事。记过一次就不改时间。

export type SetupMark = "rulesReviewedAt" | "taxReviewedAt" | "qrPrintedAt" | "dismissedAt";
export type SetupState = Record<SetupMark, Date | null>;

const NONE: SetupState = { rulesReviewedAt: null, taxReviewedAt: null, qrPrintedAt: null, dismissedAt: null };

export async function getSetupState(branchId: number): Promise<SetupState> {
  const [row] = await db
    .select()
    .from(branchSetup)
    .where(and(eq(branchSetup.brandId, CURRENT_BRAND_ID), eq(branchSetup.branchId, branchId)));
  return row ?? NONE;
}

export async function markSetup(branchId: number, mark: SetupMark, exec: Pick<typeof db, "insert"> = db): Promise<void> {
  await exec
    .insert(branchSetup)
    .values({ branchId, brandId: CURRENT_BRAND_ID, [mark]: new Date() })
    .onConflictDoUpdate({ target: branchSetup.branchId, set: { [mark]: sql`coalesce(${branchSetup[mark]}, now())` } });
}
