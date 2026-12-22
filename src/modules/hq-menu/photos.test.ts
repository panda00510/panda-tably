import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { getImage, mediaHash } from "@/modules/media";
import { mediaAssets } from "@/modules/media/schema"; // eslint-disable-line no-restricted-imports -- 测试改时间戳 / 清理数据
import { menuCategories, menuItems } from "./schema";
import { createCategory, createItem, itemInput, PhotoNotFoundError, setItemActive, updateItem, uploadDishPhoto } from "./service";
import { allergenConflicts } from "./tags";

const categoryIds: number[] = [];
const hashes: string[] = [];
const focus = { x: 0.5, y: 0.5 };

/** 每次颜色不同 → 内容哈希不同。 */
const picture = () =>
  sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: Math.random() * 255, g: Math.random() * 255, b: Math.random() * 255 } },
  })
    .png()
    .toBuffer();
async function upload(input?: Buffer) {
  const saved = await uploadDishPhoto(input ?? (await picture()), focus);
  hashes.push(saved.hash);
  return saved;
}
const exists = async (url: string) => (await getImage(mediaHash(url)!)) !== null;

async function category() {
  const c = await createCategory({ name: { en: `Photos ${Math.random().toString(36).slice(2, 8)}` } });
  categoryIds.push(c.id);
  return c.id;
}

afterAll(async () => {
  if (categoryIds.length) {
    await db.delete(menuItems).where(inArray(menuItems.categoryId, categoryIds));
    await db.delete(menuCategories).where(inArray(menuCategories.id, categoryIds));
  }
  if (hashes.length) await db.delete(mediaAssets).where(inArray(mediaAssets.hash, hashes));
  await pool.end();
});

describe("dish photos", () => {
  test("the same picture is stored once", async () => {
    const input = await picture();
    const first = await upload(input);
    const second = await upload(input);
    expect(second.url).toBe(first.url);
    const rows = await db.select({ hash: mediaAssets.hash }).from(mediaAssets).where(eq(mediaAssets.hash, first.hash));
    expect(rows).toHaveLength(1);
  });

  test("replacing or removing a photo deletes it only when no dish (archived included) still uses it", async () => {
    const categoryId = await category();
    const shared = await upload();
    const next = await upload();
    const base = { categoryId, priceCents: 500 };
    const a = await createItem({ ...base, name: { en: "A" }, imageUrl: shared.url });
    const b = await createItem({ ...base, name: { en: "B" }, imageUrl: shared.url });
    await setItemActive(b.id, false);

    await updateItem(a.id, { ...base, name: { en: "A" }, imageUrl: next.url });
    expect(await exists(shared.url)).toBe(true); // B（已归档）还在用

    await updateItem(b.id, { ...base, name: { en: "B" }, imageUrl: null });
    expect(await exists(shared.url)).toBe(false);

    // 换成外链也算删掉本站图片
    await updateItem(a.id, { ...base, name: { en: "A" }, imageUrl: "https://cdn.example.com/a.jpg" });
    expect(await exists(next.url)).toBe(false);
  });

  test("a dish can't point at a photo that was never uploaded", async () => {
    const categoryId = await category();
    const missing = `/media/${"0".repeat(64)}.webp`;
    await expect(createItem({ categoryId, name: { en: "Ghost" }, priceCents: 1, imageUrl: missing })).rejects.toBeInstanceOf(PhotoNotFoundError);
    for (const imageUrl of ["/media/abc.webp", "/etc/passwd", "http://cdn.example.com/a.jpg"])
      expect(itemInput.safeParse({ categoryId, name: { en: "x" }, priceCents: 1, imageUrl }).success).toBe(false);
  });

  test("uploads nobody saved are cleared after a day; used ones stay", async () => {
    const categoryId = await category();
    const orphan = await upload();
    const used = await upload();
    await createItem({ categoryId, name: { en: "Kept" }, priceCents: 1, imageUrl: used.url });
    await db
      .update(mediaAssets)
      .set({ updatedAt: new Date(Date.now() - 2 * 86_400_000) })
      .where(inArray(mediaAssets.hash, [orphan.hash, used.hash]));
    const fresh = await upload();
    expect(await exists(orphan.url)).toBe(false);
    expect(await exists(used.url)).toBe(true);
    expect(await exists(fresh.url)).toBe(true);
  });
});

describe("dish tags", () => {
  const dish = { categoryId: 1, name: { en: "x" }, priceCents: 1 };

  test("unset means not stated", () => {
    expect(itemInput.parse(dish)).toMatchObject({ spiceLevel: null, tags: [], allergens: [] });
  });

  test("values are deduplicated, ordered, and vegan implies vegetarian", () => {
    const parsed = itemInput.parse({ ...dish, spiceLevel: 0, tags: ["vegan", "signature", "vegan"], allergens: ["soy", "nuts", "soy"] });
    expect(parsed).toMatchObject({ spiceLevel: 0, tags: ["signature", "vegetarian", "vegan"], allergens: ["nuts", "soy"] });
  });

  test.each([
    ["spice above 3", { spiceLevel: 4 }],
    ["negative spice", { spiceLevel: -1 }],
    ["unknown tag", { tags: ["keto"] }],
    ["unknown allergen", { allergens: ["sesame"] }],
    ["vegetarian with fish", { tags: ["vegetarian"], allergens: ["fish"] }],
    ["vegan with egg", { tags: ["vegan"], allergens: ["egg"] }],
  ])("rejects %s", (_, extra) => {
    expect(itemInput.safeParse({ ...dish, ...extra }).success).toBe(false);
  });

  test("vegetarian may contain dairy and egg", () => {
    expect(allergenConflicts(["vegetarian"], ["dairy", "egg"])).toEqual([]);
  });
});
