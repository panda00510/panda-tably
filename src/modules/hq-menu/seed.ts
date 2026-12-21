import { listBranches } from "@/modules/branches";
import { createCategory, createItem, listCategories, setBranchItem } from "./service";

// 一套小菜单：演示必选单选（辣度）、多选加料、分店估清 / 改价 / 下架。
const demoMenu = [
  {
    name: { en: "Mains", zh: "主食" },
    items: [
      {
        name: { en: "Hainanese Chicken Rice", zh: "海南鸡饭" },
        description: { en: "Poached chicken, fragrant rice, chilli and ginger.", zh: "白切鸡配油饭、辣椒酱和姜蓉。" },
        priceCents: 680,
        optionGroups: [
          {
            name: { en: "Chicken", zh: "鸡肉" },
            minSelect: 1,
            maxSelect: 1,
            options: [
              { name: { en: "Steamed", zh: "白切" } },
              { name: { en: "Roasted", zh: "烧鸡" } },
            ],
          },
          {
            name: { en: "Add-ons", zh: "加料" },
            minSelect: 0,
            maxSelect: 2,
            options: [
              { name: { en: "Braised egg", zh: "卤蛋" }, priceDeltaCents: 120 },
              { name: { en: "Extra chicken", zh: "加鸡肉" }, priceDeltaCents: 350 },
            ],
          },
        ],
      },
      {
        name: { en: "Mala Xiang Guo", zh: "麻辣香锅" },
        description: { en: "Stir-fried in house mala paste.", zh: "自家麻辣酱现炒。" },
        priceCents: 1880,
        optionGroups: [
          {
            name: { en: "Spice level", zh: "辣度" },
            minSelect: 1,
            maxSelect: 1,
            options: [
              { name: { en: "Mild", zh: "微辣" } },
              { name: { en: "Medium", zh: "中辣" } },
              { name: { en: "Extra hot", zh: "特辣" } },
            ],
          },
        ],
      },
      { name: { en: "Char Kway Teow", zh: "炒粿条" }, priceCents: 780 },
    ],
  },
  {
    name: { en: "Drinks", zh: "饮品" },
    items: [
      {
        name: { en: "Kopi", zh: "咖啡" },
        priceCents: 220,
        optionGroups: [
          {
            name: { en: "Sugar", zh: "甜度" },
            minSelect: 1,
            maxSelect: 1,
            options: [{ name: { en: "Normal", zh: "正常" } }, { name: { en: "Less sweet", zh: "少糖" } }, { name: { en: "No sugar", zh: "无糖" } }],
          },
        ],
      },
      { name: { en: "Barley Water", zh: "薏米水" }, priceCents: 250 },
    ],
  },
];

/** 菜单为空时才建示例数据（菜单之后由总部在后台维护，重复执行不覆盖）。返回本次新建的菜品数。 */
export async function seedMenu(): Promise<number> {
  if ((await listCategories()).length > 0) return 0;
  const items = [];
  for (const c of demoMenu) {
    const category = await createCategory({ name: c.name });
    for (const item of c.items) items.push(await createItem({ ...item, categoryId: category.id }));
  }

  const bySlug = new Map((await listBranches()).map((b) => [b.slug, b.id]));
  const [chickenRice, mala, kwayTeow] = items;
  const chinatown = bySlug.get("chinatown");
  const tanjongPagar = bySlug.get("tanjong-pagar");
  if (chinatown) await setBranchItem(chinatown, kwayTeow!.id, { enabled: false }); // 本店不卖
  if (tanjongPagar) {
    await setBranchItem(tanjongPagar, mala!.id, { soldOut: true }); // 今天估清
    await setBranchItem(tanjongPagar, chickenRice!.id, { priceOverrideCents: 750 }); // 夜宵店价格略高
  }
  return items.length;
}
