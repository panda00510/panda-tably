import { z } from "zod";

// 从外面进来的值的公共底线（M8.5）。超出这些的值写进 / 查 Postgres 会直接抛错变成 500。

/** Postgres integer 主键。z.int() 放得进 2^53，数据库放不下。 */
export const dbId = z.int32().positive();
export const isDbId = (n: unknown): n is number => dbId.safeParse(n).success;

/** text / jsonb 存不了 NUL 和落单的代理项（半个表情）。 */
export const isStorableText = (s: string) => !/[\0\p{Surrogate}]/u.test(s);
export const textInput = () => z.string().refine(isStorableText, "Contains characters that cannot be stored");

/** 本世纪里真实存在的日历日。公元 0 年、9999 年之类会让日期运算和数据库出错。 */
export const dateInput = z.iso.date().startsWith("20");
