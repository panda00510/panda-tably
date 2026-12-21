-- 防撞单的最后一道闸：同一张桌上，active 的占用时段不能重叠（半开区间，21:00 结束和 21:00 开始不冲突）。
-- 后到的事务会撞到这个约束，Postgres 报 23P01（exclusion_violation）。
-- Drizzle 不能声明排他约束，所以手写在这里；它不在快照里，也不会被后续的 db:generate 当成漂移。
ALTER TABLE "table_blocks"
  ADD CONSTRAINT "table_blocks_no_overlap"
  EXCLUDE USING gist ("table_id" WITH =, "during" WITH &&) WHERE ("active");
