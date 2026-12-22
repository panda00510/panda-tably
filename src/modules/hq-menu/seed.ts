import type { z } from "zod";
import { listBranches } from "@/modules/branches";
import {
  createCategory,
  createItem,
  listCategories,
  listItems,
  reorderCategories,
  setBranchItem,
  updateItem,
  type itemInput,
  type MenuItem,
} from "./service";

// 示例菜单：新加坡中餐馆常见的 24 道菜、5 个分类，演示必选单选、多选加料、分量加价，以及分店估清 / 改价 / 下架。
// 不带图片（照片由门店自己拍了上传）。过敏原和标签只是示例，上线前要让厨房逐道核对。
// 注意：e2e 和测试依赖其中 5 道菜的名称、价格和选项（海南鸡饭、麻辣香锅、炒粿条、咖啡、薏米水），不要改。

type SeedDish = Omit<z.input<typeof itemInput>, "categoryId" | "name"> & { name: { en: string; zh: string } };

const t = (en: string, zh: string) => ({ en, zh });
const pickOne = (name: { en: string; zh: string }, choices: [string, string, number?][]) => ({
  name,
  minSelect: 1,
  maxSelect: 1,
  options: choices.map(([en, zh, priceDeltaCents]) => ({ name: t(en, zh), priceDeltaCents: priceDeltaCents ?? 0 })),
});

const dish = (en: string, zh: string, priceCents: number, descEn: string, descZh: string, rest: Partial<SeedDish> = {}): SeedDish => ({
  name: t(en, zh),
  description: t(descEn, descZh),
  priceCents,
  ...rest,
});

const demoMenu: { name: { en: string; zh: string }; items: SeedDish[] }[] = [
  {
    name: t("Appetisers", "开胃小菜"),
    items: [
      dish("Smashed Cucumber", "拍黄瓜", 580, "Garlic, black vinegar and a little chilli oil.", "蒜蓉、陈醋，淋一点辣油。", { tags: ["vegan"], spiceLevel: 1, allergens: ["soy"] }),
      dish("Wontons in Chilli Oil", "红油抄手", 880, "Pork and prawn wontons in a sesame chilli sauce.", "鲜肉虾仁抄手，配芝麻红油。", { spiceLevel: 2, allergens: ["shellfish", "gluten", "soy"] }),
      dish("Vegetable Spring Rolls", "素春卷", 680, "Crisp rolls filled with cabbage, carrot and mushroom.", "包菜、胡萝卜和香菇馅，炸得酥脆。", { tags: ["vegetarian"], allergens: ["gluten", "soy"] }),
      dish("Salted Egg Fish Skin", "咸蛋鱼皮", 980, "Fried fish skin tossed in salted egg yolk.", "炸鱼皮裹咸蛋黄。", { tags: ["signature"], allergens: ["fish", "dairy", "egg"] }),
    ],
  },
  {
    name: t("Mains", "主食"),
    items: [
      dish("Hainanese Chicken Rice", "海南鸡饭", 680, "Poached chicken, fragrant rice, chilli and ginger.", "白切鸡配油饭、辣椒酱和姜蓉。", {
        tags: ["signature"],
        allergens: ["soy"],
        optionGroups: [
          pickOne(t("Chicken", "鸡肉"), [["Steamed", "白切"], ["Roasted", "烧鸡"]]),
          {
            name: t("Add-ons", "加料"),
            minSelect: 0,
            maxSelect: 2,
            options: [
              { name: t("Braised egg", "卤蛋"), priceDeltaCents: 120 },
              { name: t("Extra chicken", "加鸡肉"), priceDeltaCents: 350 },
            ],
          },
        ],
      }),
      dish("Mala Xiang Guo", "麻辣香锅", 1880, "Stir-fried in house mala paste.", "自家麻辣酱现炒。", {
        allergens: ["soy"],
        optionGroups: [pickOne(t("Spice level", "辣度"), [["Mild", "微辣"], ["Medium", "中辣"], ["Extra hot", "特辣"]])],
      }),
      dish("Char Kway Teow", "炒粿条", 780, "Wok-fried flat noodles with prawns, egg and bean sprouts.", "大火快炒粿条，配虾、鸡蛋和豆芽。", { spiceLevel: 1, allergens: ["shellfish", "egg", "soy"] }),
      dish("Yangzhou Fried Rice", "扬州炒饭", 980, "Egg fried rice with prawns, char siu and peas.", "蛋炒饭配虾仁、叉烧和青豆。", { allergens: ["shellfish", "egg", "soy"] }),
      dish("Wonton Noodles", "云吞面", 780, "Springy egg noodles with prawn wontons.", "弹牙蛋面配鲜虾云吞。", {
        allergens: ["shellfish", "gluten", "egg", "soy"],
        optionGroups: [pickOne(t("Style", "做法"), [["Soup", "汤面"], ["Dry", "干捞"]])],
      }),
      dish("Seafood Hor Fun", "滑蛋河粉", 1080, "Rice noodles in a silky egg gravy with fish and prawns.", "河粉淋滑蛋芡汁，配鱼片和虾仁。", { allergens: ["fish", "shellfish", "egg", "soy"] }),
      dish("Vegetable Bee Hoon", "素炒米粉", 680, "Rice vermicelli with shredded vegetables and mushrooms.", "米粉配时蔬丝和香菇。", { tags: ["vegan"], spiceLevel: 0, allergens: ["soy"] }),
    ],
  },
  {
    name: t("Wok Dishes", "热炒"),
    items: [
      dish("Cereal Prawns", "麦片虾", 2280, "Crispy prawns tossed in butter, cereal and curry leaves.", "酥虾裹牛油麦片和咖喱叶。", { tags: ["signature"], allergens: ["shellfish", "dairy", "gluten"] }),
      dish("Hong Kong Steamed Sea Bass", "港蒸鲈鱼", 2680, "Steamed with ginger, spring onion and light soy.", "姜葱清蒸，淋豉油。", { spiceLevel: 0, allergens: ["fish", "soy"] }),
      dish("Sweet and Sour Pork", "咕咾肉", 1480, "Pineapple, capsicum and a tangy glaze.", "凤梨、彩椒配酸甜汁。", {
        allergens: ["gluten", "soy"],
        optionGroups: [pickOne(t("Portion", "分量"), [["Regular", "小份"], ["Large", "大份", 600]])],
      }),
      dish("Kung Pao Chicken", "宫保鸡丁", 1380, "Chicken with dried chilli, Sichuan pepper and peanuts.", "干辣椒、花椒和花生爆炒鸡丁。", { spiceLevel: 2, allergens: ["nuts", "soy"] }),
      dish("Mapo Tofu", "麻婆豆腐", 1180, "Soft tofu and minced pork in a numbing chilli sauce.", "嫩豆腐配肉末，又麻又辣。", { spiceLevel: 3, allergens: ["gluten", "soy"] }),
      dish("Garlic Kai Lan", "蒜蓉炒芥兰", 1080, "Kai lan stir-fried with plenty of garlic.", "芥兰配足量蒜蓉清炒。", { tags: ["vegan"], spiceLevel: 0 }),
    ],
  },
  {
    name: t("Desserts", "甜品"),
    items: [
      dish("Mango Pomelo Sago", "杨枝甘露", 680, "Chilled mango cream with pomelo and sago.", "冰凉芒果露配柚子和西米。", { tags: ["signature", "vegetarian"], allergens: ["dairy"] }),
      dish("Black Sesame Tang Yuan", "黑芝麻汤圆", 580, "Glutinous rice balls with a black sesame filling.", "糯米汤圆，黑芝麻流心。", {
        tags: ["vegetarian"],
        optionGroups: [pickOne(t("Soup", "汤底"), [["Ginger syrup", "姜汤"], ["Plain", "清汤"]])],
      }),
      dish("Almond Jelly", "杏仁豆腐", 480, "Silky almond jelly with longan.", "嫩滑杏仁豆腐配龙眼。", { allergens: ["nuts", "dairy"] }),
    ],
  },
  {
    name: t("Drinks", "饮品"),
    items: [
      dish("Kopi", "咖啡", 220, "Local coffee brewed with condensed milk.", "南洋咖啡，加炼奶。", {
        allergens: ["dairy"],
        optionGroups: [pickOne(t("Sugar", "甜度"), [["Normal", "正常"], ["Less sweet", "少糖"], ["No sugar", "无糖"]])],
      }),
      dish("Barley Water", "薏米水", 250, "Home-boiled and lightly sweetened.", "每日现煮，微甜。", { tags: ["vegan"] }),
      dish("Teh Tarik", "拉茶", 240, "Pulled milk tea, frothy on top.", "现拉奶茶，泡沫绵密。", {
        allergens: ["dairy"],
        optionGroups: [pickOne(t("Temperature", "冷热"), [["Hot", "热"], ["Iced", "冰", 40]])],
      }),
      dish("Chinese Tea", "中国茶", 150, "Free refills of hot water.", "热水免费续。", {
        tags: ["vegan"],
        optionGroups: [pickOne(t("Tea", "茶叶"), [["Pu-erh", "普洱"], ["Jasmine", "茉莉花"], ["Chrysanthemum", "菊花"]])],
      }),
    ],
  },
];

// 建好之后一次都没改过（updateItem / 排序 / 归档都会刷新 updatedAt）。
const untouched = (row: { createdAt: Date; updatedAt: Date }) => row.createdAt.getTime() === row.updatedAt.getTime();

/** 早先只有 5 道菜的示例库：没人改过的菜补上描述和标签。名称、价格、选项一律不动。 */
async function backfill(item: MenuItem, seed: SeedDish) {
  if (!untouched(item) || item.spiceLevel !== null || item.tags.length > 0 || item.allergens.length > 0) return;
  const hasDescription = Object.values(item.description).some((v) => v?.trim());
  await updateItem(item.id, {
    ...item,
    name: item.name as SeedDish["name"],
    description: hasDescription ? item.description : seed.description,
    spiceLevel: seed.spiceLevel ?? null,
    tags: seed.tags ?? [],
    allergens: seed.allergens ?? [],
  });
}

/**
 * 补齐示例菜单，返回本次新建的菜品数。可重复执行：
 * - 只要库里出现示例之外的分类或菜名（门店自己的菜单，或改过名），整个跳过；
 * - 已有的菜不覆盖（只给从没改过的旧示例菜补描述和标签）。
 */
export async function seedMenu(): Promise<number> {
  const [categories, items] = await Promise.all([listCategories(), listItems({ includeArchived: true })]);
  const seedCategories = new Set(demoMenu.map((c) => c.name.en));
  const seedDishes = new Set(demoMenu.flatMap((c) => c.items.map((i) => i.name.en)));
  if (categories.some((c) => !seedCategories.has(c.name.en!)) || items.some((i) => !seedDishes.has(i.name.en!))) return 0;

  const existing = new Map(items.map((i) => [i.name.en!, i]));
  const categoryIds = new Map(categories.map((c) => [c.name.en!, c.id]));
  const created = new Map<string, number>();
  for (const c of demoMenu) {
    for (const seed of c.items) {
      const item = existing.get(seed.name.en);
      if (item) {
        await backfill(item, seed);
        continue;
      }
      let categoryId = categoryIds.get(c.name.en);
      if (categoryId === undefined) {
        categoryId = (await createCategory({ name: c.name })).id;
        categoryIds.set(c.name.en, categoryId);
      }
      created.set(seed.name.en, (await createItem({ ...seed, categoryId })).id);
    }
  }

  // 补进来的分类默认排在最后；原有分类没被改过时，按示例顺序重排。
  if (created.size > 0 && categories.every(untouched)) {
    await reorderCategories(demoMenu.map((c) => categoryIds.get(c.name.en)).filter((id) => id !== undefined));
  }

  // 分店差异只在全新的菜单上演示。
  if (items.length === 0) {
    const bySlug = new Map((await listBranches()).map((b) => [b.slug, b.id]));
    const id = (name: string) => created.get(name)!;
    const chinatown = bySlug.get("chinatown");
    const tanjongPagar = bySlug.get("tanjong-pagar");
    if (chinatown) await setBranchItem(chinatown, id("Char Kway Teow"), { enabled: false }); // 本店不卖
    if (tanjongPagar) {
      await setBranchItem(tanjongPagar, id("Mala Xiang Guo"), { soldOut: true }); // 今天估清
      await setBranchItem(tanjongPagar, id("Hainanese Chicken Rice"), { priceOverrideCents: 750 }); // 夜宵店价格略高
    }
  }
  return created.size;
}
