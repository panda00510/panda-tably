import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import type { Executor } from "@/modules/branch-tables";
import { taxRules } from "./schema";
import { ORDER_TYPES, taxRulesInput, type OrderType, type TaxRule } from "./tax";

/**
 * 默认税费（新加坡）：堂食 10% Service Charge（不级联）再叠 9% GST（级联：基数含 SC）；外带只有 GST。
 * 新门店没有自动继承：门店创建后由 app 层调 seedDefaultTaxRules 写入，种子脚本和迁移里也补齐（ARCHITECTURE 第 28 节）。
 */
export const DEFAULT_TAX_RULES: Record<OrderType, TaxRule[]> = {
  dine_in: [
    { name: "Service Charge", rateBp: 1000, cascading: false },
    { name: "GST", rateBp: 900, cascading: true },
  ],
  takeaway: [{ name: "GST", rateBp: 900, cascading: true }],
};

/** 某门店某订单类型没有任何税费规则：配置缺失。宁可报错也不悄悄不收税。 */
export class MissingTaxRulesError extends Error {
  constructor(
    readonly branchId: number,
    readonly orderType: OrderType,
  ) {
    super(`Branch ${branchId} has no ${orderType} tax rules`);
  }
}

const inScope = (branchId: number, orderType: OrderType) =>
  and(eq(taxRules.brandId, CURRENT_BRAND_ID), eq(taxRules.branchId, branchId), eq(taxRules.orderType, orderType));

// 同一门店同一类型的写入（保存 / 补默认）先拿咨询锁排队。
const lockType = (tx: Executor, branchId: number, orderType: OrderType) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(${branchId}, ${ORDER_TYPES.indexOf(orderType)})`);

/** 取一组规则（按 seq 即计算顺序）。没有规则行抛 MissingTaxRulesError。 */
export async function getTaxRules(branchId: number, orderType: OrderType, exec: Executor = db): Promise<TaxRule[]> {
  const rows = await exec.select().from(taxRules).where(inScope(branchId, orderType)).orderBy(asc(taxRules.seq));
  if (rows.length === 0) throw new MissingTaxRulesError(branchId, orderType);
  return rows.map((r) => ({ name: r.name, rateBp: r.rateBp, cascading: r.cascading }));
}

/** 设置页用：两种订单类型各一组，没配置的是空数组（不抛错）。 */
export async function listTaxRules(branchId: number, exec: Executor = db): Promise<Record<OrderType, TaxRule[]>> {
  const rows = await exec
    .select()
    .from(taxRules)
    .where(and(eq(taxRules.brandId, CURRENT_BRAND_ID), eq(taxRules.branchId, branchId)))
    .orderBy(asc(taxRules.seq));
  const out: Record<OrderType, TaxRule[]> = { dine_in: [], takeaway: [] };
  for (const r of rows) out[r.orderType].push({ name: r.name, rateBp: r.rateBp, cascading: r.cascading });
  return out;
}

/**
 * 整组替换一种订单类型的规则（数组顺序 = 计算顺序）。至少 1 条：要「不收税」就配一条 0%，而不是留空（留空会让结账报错）。
 * 入参过 zod（名字、0–10000bp、最多 10 条）；非法抛 ZodError。
 * 同一门店同一类型的两次保存先拿咨询锁排队：删旧插新在一个事务里，不会交错出 (branch, type, seq) 冲突或混合两份规则。
 */
export async function replaceTaxRules(branchId: number, orderType: OrderType, input: unknown, exec: Executor = db): Promise<TaxRule[]> {
  const rules = taxRulesInput.min(1).parse(input);
  await exec.transaction(async (tx) => {
    await lockType(tx, branchId, orderType);
    await tx.delete(taxRules).where(inScope(branchId, orderType));
    await tx.insert(taxRules).values(rules.map((r, i) => ({ branchId, orderType, seq: i + 1, ...r })));
  });
  return rules;
}

/** 给还没有规则的订单类型写入默认税费；已有规则的（哪怕只有一条）整组不动，可重复执行。返回新写入了哪些类型。 */
export async function seedDefaultTaxRules(branchId: number, exec: Executor = db): Promise<OrderType[]> {
  const created: OrderType[] = [];
  for (const orderType of ORDER_TYPES) {
    await exec.transaction(async (tx) => {
      await lockType(tx, branchId, orderType);
      const [existing] = await tx.select({ id: taxRules.id }).from(taxRules).where(inScope(branchId, orderType)).limit(1);
      if (existing) return;
      await tx.insert(taxRules).values(DEFAULT_TAX_RULES[orderType].map((r, i) => ({ branchId, orderType, seq: i + 1, ...r })));
      created.push(orderType);
    });
  }
  return created;
}
