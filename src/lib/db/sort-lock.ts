import { sql } from "drizzle-orm";

/*
 * 排序号的事务级锁。两类问题都靠它：
 * - 新建时「取最大值 + 1」再插入，并发的两个会拿到同一个号；
 * - 拖拽重排逐行 UPDATE，两个人用相反的顺序同时提交会死锁。
 * 同一个 scope 的事务排队执行。ponytail: 整个菜单库一把锁，后台改排序很少，不需要更细。
 */
export const lockSortOrder = (tx: { execute: (query: ReturnType<typeof sql>) => unknown }, scope: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`panda-tably:sort:${scope}`}))`);
