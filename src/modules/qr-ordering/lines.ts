import { asc, inArray, sql } from "drizzle-orm";
import type { Executor } from "@/modules/branch-tables";
import { orderLineCancellations, orderLines } from "./schema";

// 订单行的「还剩几份」：行本身永远是下单时的样子（D34），退掉的份数在 order_line_cancellations 里。
// 读订单行的地方（账单、厨房、客人「已点」、没出的菜、员工桌台面板）一律用这里的两样东西，别直接用 quantity。

/** SQL 条件：这一行还有没退完的份数。写明表名：drizzle 在单表查询里会把列名写成不带表名的，子查询里会认错。 */
export const stillOrdered = sql`order_lines.quantity > coalesce((select sum(c.quantity) from order_line_cancellations c where c.line_id = order_lines.id), 0)`;

export type Cancellation = typeof orderLineCancellations.$inferSelect;

/** 给订单行补上退菜记录、已退份数和剩余份数。 */
export async function withCancellations<T extends Pick<typeof orderLines.$inferSelect, "id" | "quantity">>(lines: T[], exec: Executor) {
  const rows =
    lines.length === 0
      ? []
      : await exec
          .select()
          .from(orderLineCancellations)
          .where(inArray(orderLineCancellations.lineId, lines.map((l) => l.id)))
          .orderBy(asc(orderLineCancellations.id));
  return lines.map((line) => {
    const cancellations = rows.filter((c) => c.lineId === line.id);
    const cancelled = cancellations.reduce((n, c) => n + c.quantity, 0);
    return { ...line, cancellations, cancelled, remaining: line.quantity - cancelled };
  });
}
