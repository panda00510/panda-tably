import { listBranches } from "@/modules/branches";
import { seedDefaultTaxRules } from "./tax-rules";

/** 给所有门店补默认税费（只补没有规则的类型）。可重复执行；返回补了多少组。 */
export async function seedTaxRules(): Promise<number> {
  let groups = 0;
  for (const { id } of await listBranches({ includeInactive: true })) groups += (await seedDefaultTaxRules(id)).length;
  return groups;
}
