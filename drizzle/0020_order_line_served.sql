ALTER TABLE "order_lines" ADD COLUMN "served_at" timestamp with time zone;--> statement-breakpoint
-- 旧数据：已出的整张票，各行都算已出，时间沿用整票的出单时间（撤销整票时靠它认出是同一次出的）。
UPDATE "order_lines" SET "served_at" = b."served_at" FROM "order_batches" b WHERE b."id" = "order_lines"."batch_id" AND b."status" = 'served';
