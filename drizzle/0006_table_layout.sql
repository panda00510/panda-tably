CREATE TABLE "branch_special_dates" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "branch_special_dates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"date" date NOT NULL,
	"periods" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_special_dates_periods_valid" CHECK (jsonb_typeof("branch_special_dates"."periods") = 'array' AND jsonb_array_length("branch_special_dates"."periods") <= 4),
	CONSTRAINT "branch_special_dates_note_len" CHECK (char_length("branch_special_dates"."note") <= 80)
);
--> statement-breakpoint
ALTER TABLE "dining_tables" ADD COLUMN "pos_x" integer;--> statement-breakpoint
ALTER TABLE "dining_tables" ADD COLUMN "pos_y" integer;--> statement-breakpoint
ALTER TABLE "branch_special_dates" ADD CONSTRAINT "branch_special_dates_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "branch_special_dates_branch_date_uq" ON "branch_special_dates" USING btree ("branch_id","date");--> statement-breakpoint
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_pos_valid" CHECK (("dining_tables"."pos_x" IS NULL) = ("dining_tables"."pos_y" IS NULL) AND ("dining_tables"."pos_x" IS NULL OR ("dining_tables"."pos_x" BETWEEN 0 AND 18 AND "dining_tables"."pos_y" BETWEEN 0 AND 10)));--> statement-breakpoint
-- 已有的在用桌台没有位置：按桌号顺序在各自区域里每行 10 张（每张占 2×2 格）排开，之后可以在界面里拖动。
UPDATE "dining_tables" AS t
SET "pos_x" = ((s.rn - 1) % 10) * 2, "pos_y" = ((s.rn - 1) / 10) * 2
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "area_id" ORDER BY "code", "id") AS rn
  FROM "dining_tables" WHERE "is_active"
) AS s
WHERE t."id" = s."id" AND s.rn <= 60;
