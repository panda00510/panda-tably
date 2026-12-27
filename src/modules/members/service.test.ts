import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isUniqueViolation } from "@/lib/db/errors";
import { getMember, getMemberByPhone, listMembers, maskPhone, PAGE_SIZE, upsertMember } from "./service";
import { members } from "./schema";

// 测试库在各测试文件间共享：每次运行一个随机号段，只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const base = 70_000_000 + Math.floor(Math.random() * 9_000_000);
let counter = 0;
const nextPhone = () => `+65${base + ++counter * 3}`;
const phones: string[] = [];
const newPhone = () => {
  const p = nextPhone();
  phones.push(p);
  return p;
};
const OTHER_BRAND = 9_999;

afterAll(async () => {
  if (phones.length) await db.delete(members).where(inArray(members.phone, phones));
  await db.delete(members).where(eq(members.brandId, OTHER_BRAND));
  await pool.end();
});

describe("upsertMember", () => {
  test("creates a member, then keeps the latest name / locale and moves last_seen_at forward only", async () => {
    const phone = newPhone();
    const first = await upsertMember({ phone, name: "Alex Tan", locale: "en", overwriteName: true });
    expect(first).toMatchObject({ phone, name: "Alex Tan", locale: "en", brandId: CURRENT_BRAND_ID });

    const second = await upsertMember({ phone, name: "陈小明", locale: "zh", overwriteName: true });
    expect(second.id).toBe(first.id); // 同一个号，同一个会员
    expect(second).toMatchObject({ name: "陈小明", locale: "zh" });
    expect(second.firstSeenAt.getTime()).toBe(first.firstSeenAt.getTime());
    expect(second.lastSeenAt.getTime()).toBeGreaterThanOrEqual(first.lastSeenAt.getTime());
    expect(await getMemberByPhone(phone)).toMatchObject({ id: first.id, name: "陈小明" });
    expect(await getMember(first.id)).toMatchObject({ phone });
  });

  test("without overwriteName an existing name stays, while the locale and last_seen_at still move", async () => {
    const phone = newPhone();
    const first = await upsertMember({ phone, name: "Alex Tan", locale: "en", overwriteName: false });
    expect(first.name).toBe("Alex Tan"); // 新会员照样用填的姓名
    await db.update(members).set({ lastSeenAt: new Date("2020-01-01T00:00:00Z") }).where(eq(members.id, first.id));
    const second = await upsertMember({ phone, name: "Somebody Else", locale: "zh", overwriteName: false });
    expect(second).toMatchObject({ id: first.id, name: "Alex Tan", locale: "zh" });
    expect(second.lastSeenAt.getTime()).toBeGreaterThan(new Date("2025-01-01T00:00:00Z").getTime());
  });

  test("20 simultaneous upserts of the same phone leave exactly one member row", async () => {
    const phone = newPhone();
    const rows = await Promise.all(Array.from({ length: 20 }, (_, i) => upsertMember({ phone, name: `Guest ${i}`, locale: "en", overwriteName: false })));
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    const stored = await db.select().from(members).where(eq(members.phone, phone));
    expect(stored).toHaveLength(1);
  });

  test("a rolled-back transaction leaves no member behind", async () => {
    const phone = newPhone();
    await expect(
      db.transaction(async (tx) => {
        await upsertMember({ phone, name: "Ghost", locale: "en", overwriteName: true }, tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await getMemberByPhone(phone)).toBeNull();
  });

  test("the database refuses a phone that is not E.164 and a second row for the same brand + phone", async () => {
    await expect(upsertMember({ phone: "91234567", name: "Bad", locale: "en", overwriteName: true })).rejects.toSatisfy((e) => !isUniqueViolation(e));
    const phone = newPhone();
    await upsertMember({ phone, name: "A", locale: "en", overwriteName: true });
    await expect(db.insert(members).values({ brandId: CURRENT_BRAND_ID, phone, name: "dup", locale: "en" })).rejects.toSatisfy(isUniqueViolation);
  });

  test("the same phone in another brand is a different member", async () => {
    const phone = newPhone();
    const mine = await upsertMember({ phone, name: "Mine", locale: "en", overwriteName: true });
    const [other] = await db.insert(members).values({ brandId: OTHER_BRAND, phone, name: "Other brand", locale: "en" }).returning();
    expect(other!.id).not.toBe(mine.id);
    expect((await getMemberByPhone(phone))?.name).toBe("Mine");
    expect((await listMembers({ query: phone })).rows.map((r) => r.id)).toEqual([mine.id]); // 别的品牌的不会被列出（按完整号码搜：后几位会撞上共享测试库里的旧数据）
    expect(await getMember(other!.id)).toBeNull();
  });
});

describe("listMembers", () => {
  // 一个只有本次运行才有的名字前缀，搜索时不会碰到库里别的会员。
  const tag = `Zq${suffix}`;
  const seed = async (n: number) => {
    const made = [];
    for (let i = 0; i < n; i++) made.push(await upsertMember({ phone: newPhone(), name: `${tag} Member ${String(i).padStart(2, "0")}`, locale: "en", overwriteName: true }));
    return made;
  };

  test("searches by name (case-insensitive) and by any run of phone digits; blank means everything", async () => {
    const [a] = await seed(1);
    const b = await upsertMember({ phone: newPhone(), name: `Wei Ling ${suffix}`, locale: "zh", overwriteName: true });
    expect((await listMembers({ query: tag.toLowerCase() })).rows.map((r) => r.id)).toEqual([a!.id]);
    expect((await listMembers({ query: `  wei ling ${suffix}  ` })).rows.map((r) => r.id)).toEqual([b.id]);
    expect((await listMembers({ query: b.phone.slice(-7) })).rows.map((r) => r.id)).toContain(b.id); // 尾号片段
    expect((await listMembers({ query: `${b.phone.slice(0, 3)} ${b.phone.slice(3, 7)}-${b.phone.slice(7)}` })).rows.map((r) => r.id)).toContain(b.id); // 带空格 / 连字符
    expect((await listMembers({ query: "   " })).total).toBeGreaterThanOrEqual(2);
    expect((await listMembers({ query: `nobody-${suffix}` })).rows).toEqual([]);
  });

  test("LIKE wildcards in the search box are literal", async () => {
    await seed(1);
    expect((await listMembers({ query: `${tag}%` })).total).toBe(0);
    expect((await listMembers({ query: `${tag}_Member` })).total).toBe(0);
    expect((await listMembers({ query: "%" })).rows.every((r) => r.name.includes("%"))).toBe(true);
  });

  test("paginates newest first with stable pages, and clamps out-of-range pages", async () => {
    const made = await seed(PAGE_SIZE + 5);
    const q = { query: `${tag} Member` };
    const p1 = await listMembers({ ...q, page: 1 });
    const p2 = await listMembers({ ...q, page: 2 });
    expect(p1.rows).toHaveLength(PAGE_SIZE);
    expect(p1.total).toBeGreaterThanOrEqual(made.length);
    expect(p1.pageCount).toBe(Math.ceil(p1.total / PAGE_SIZE));
    const ids = [...p1.rows, ...p2.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length); // 两页不重叠
    // 最近订座的在前
    for (const page of [p1, p2]) for (let i = 1; i < page.rows.length; i++) expect(page.rows[i - 1]!.lastSeenAt.getTime()).toBeGreaterThanOrEqual(page.rows[i]!.lastSeenAt.getTime());
    expect((await listMembers({ ...q, page: 9_999 })).page).toBe(p1.pageCount);
    expect((await listMembers({ ...q, page: -3 })).page).toBe(1);
    expect((await listMembers({ ...q, page: Number.NaN })).page).toBe(1);
  });

  test("a booking that touches an old member moves them to the top", async () => {
    const [old, newer] = await seed(2);
    await db.update(members).set({ lastSeenAt: new Date("2020-01-01T00:00:00Z") }).where(eq(members.id, old!.id));
    await upsertMember({ phone: old!.phone, name: old!.name, locale: "en", overwriteName: true });
    const rows = (await listMembers({ query: tag })).rows.map((r) => r.id);
    expect(rows.indexOf(old!.id)).toBeLessThan(rows.indexOf(newer!.id));
  });
});

describe("maskPhone", () => {
  test("shows only the country prefix and the last four digits", () => {
    expect(maskPhone("+6591234567")).toBe("+65 •••• 4567");
    expect(maskPhone("+14155550123")).toBe("+14 •••• 0123");
    expect(maskPhone("+6591234567")).not.toContain("9123");
  });
});
