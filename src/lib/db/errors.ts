// Drizzle 会把驱动错误包在 cause 里，两层都看。
export const pgErrorCode = (e: unknown) => {
  const code = (x: unknown) => (x && typeof x === "object" && "code" in x ? x.code : undefined);
  return code(e) ?? code((e as { cause?: unknown })?.cause);
};

/** Postgres 唯一约束冲突（23505）。 */
export const isUniqueViolation = (e: unknown) => pgErrorCode(e) === "23505";

/** 删除或改动仍被外键引用的行：普通外键报 23503，ON DELETE RESTRICT 报 23001。 */
export const isForeignKeyViolation = (e: unknown) => pgErrorCode(e) === "23503" || pgErrorCode(e) === "23001";

/** 排他约束冲突（23P01）：同一资源的时段重叠，比如同一张桌被占了两次。 */
export const isExclusionViolation = (e: unknown) => pgErrorCode(e) === "23P01";

/**
 * 死锁（40P01）。两个事务同时往排他约束里塞重叠的行时，各自都看到对方未提交的那一行、互相等待，
 * Postgres 会挑一个当牺牲品报死锁而不是 23P01。对占桌来说两者含义相同：这个时段被对方拿走了。
 * 只在保存点里把它当「撞约束」处理（牺牲品的保存点可以回滚，外层事务照常继续）。
 */
export const isDeadlock = (e: unknown) => pgErrorCode(e) === "40P01";
