import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * 同一个手机号的「订座 / 匿名化」在这里排队（事务级咨询锁，事务结束自动释放）。
 * 订座靠它让「手机号上限检查 + 写入」之间没有空档；匿名化靠它保证「检查有没有进行中的预订 + 清理」之间不会插进同一个号的新订座。
 * 先取这把锁，再动会员行 / 预订行：两边顺序一致，不会死锁。
 */
export const lockPhone = (tx: Tx, phone: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reservation-phone:${phone}`}, 0))`);
