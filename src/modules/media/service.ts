import { createHash } from "node:crypto";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { processImage } from "./image";
import { mediaUrl, type CropFocus } from "./limits";
import { mediaAssets } from "./schema";

const brandMedia = eq(mediaAssets.brandId, CURRENT_BRAND_ID);

export type SavedImage = { url: string; hash: string; width: number; height: number; byteSize: number };

/** 处理并保存一张图片。同样的内容只存一份；重复上传会刷新 updatedAt，免得被当成没人用的旧图清掉。 */
export async function saveImage(input: Buffer, opts: { aspect: number; maxWidth: number; focus: CropFocus }): Promise<SavedImage> {
  const { data, width, height } = await processImage(input, opts);
  const hash = createHash("sha256").update(data).digest("hex");
  await db
    .insert(mediaAssets)
    .values({ brandId: CURRENT_BRAND_ID, hash, data, byteSize: data.length, width, height })
    .onConflictDoUpdate({ target: [mediaAssets.brandId, mediaAssets.hash], set: { updatedAt: new Date() } });
  return { url: mediaUrl(hash), hash, width, height, byteSize: data.length };
}

export async function getImage(hash: string): Promise<Buffer | null> {
  const [row] = await db
    .select({ data: mediaAssets.data })
    .from(mediaAssets)
    .where(and(brandMedia, eq(mediaAssets.hash, hash)));
  return row?.data ?? null;
}

export async function imageExists(hash: string): Promise<boolean> {
  const rows = await db
    .select({ hash: mediaAssets.hash })
    .from(mediaAssets)
    .where(and(brandMedia, eq(mediaAssets.hash, hash)));
  return rows.length > 0;
}

/** 调用方负责先确认没人引用（本模块不知道谁在用图片）。 */
export async function deleteImages(hashes: string[]) {
  if (hashes.length > 0) await db.delete(mediaAssets).where(and(brandMedia, inArray(mediaAssets.hash, hashes)));
}

export async function listImagesOlderThan(before: Date): Promise<string[]> {
  const rows = await db
    .select({ hash: mediaAssets.hash })
    .from(mediaAssets)
    .where(and(brandMedia, lt(mediaAssets.updatedAt, before)));
  return rows.map((r) => r.hash);
}
