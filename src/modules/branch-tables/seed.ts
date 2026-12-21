import { getActiveBranchBySlug } from "@/modules/branches";
import { createArea, createTable, listAreas } from "./service";

// 两家示例门店的桌台。演示区域（大厅 / 户外 / 包间）和不同容量。
const demoLayouts = [
  {
    slug: "chinatown",
    areas: [
      {
        name: { en: "Main hall", zh: "大厅" },
        tables: [
          { code: "A1", capacityMax: 2 },
          { code: "A2", capacityMax: 2 },
          { code: "A3", capacityMin: 2, capacityMax: 4 },
          { code: "A4", capacityMin: 2, capacityMax: 4 },
          { code: "A5", capacityMin: 4, capacityMax: 8 },
        ],
      },
      {
        name: { en: "Outdoor", zh: "户外" },
        tables: [
          { code: "O1", capacityMax: 2 },
          { code: "O2", capacityMin: 2, capacityMax: 4 },
        ],
      },
    ],
  },
  {
    slug: "tanjong-pagar",
    areas: [
      {
        name: { en: "Dining room", zh: "用餐区" },
        tables: [
          { code: "T1", capacityMax: 2 },
          { code: "T2", capacityMin: 2, capacityMax: 4 },
          { code: "T3", capacityMin: 2, capacityMax: 4 },
          { code: "T4", capacityMin: 4, capacityMax: 6 },
        ],
      },
      { name: { en: "Private room", zh: "包间" }, tables: [{ code: "P1", capacityMin: 6, capacityMax: 10 }] },
    ],
  },
];

/** 每家门店只在还没有任何区域时才建，之后不覆盖店里自己的改动。返回新建的桌台总数。 */
export async function seedTables(): Promise<number> {
  let created = 0;
  for (const layout of demoLayouts) {
    const branch = await getActiveBranchBySlug(layout.slug);
    if (!branch) throw new Error(`Seed branch "${layout.slug}" missing; run seedBranches first`);
    if ((await listAreas(branch.id)).length > 0) continue;
    for (const { tables, ...area } of layout.areas) {
      const { id: areaId } = await createArea(branch.id, area);
      for (const t of tables) {
        await createTable(branch.id, { areaId, ...t });
        created++;
      }
    }
  }
  return created;
}
