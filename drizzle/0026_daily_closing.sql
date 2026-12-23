CREATE TABLE "bill_method_changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bill_method_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"bill_id" integer NOT NULL,
	"from_method" text NOT NULL,
	"to_method" text NOT NULL,
	"changed_by" integer,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_key" text NOT NULL,
	CONSTRAINT "bill_method_changes_methods_valid" CHECK ("bill_method_changes"."from_method" IN ('cash', 'card', 'other') AND "bill_method_changes"."to_method" IN ('cash', 'card', 'other') AND "bill_method_changes"."from_method" <> "bill_method_changes"."to_method")
);
--> statement-breakpoint
CREATE TABLE "unpaid_closures" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "unpaid_closures_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"session_id" integer NOT NULL,
	"table_code" text NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"closed_by" integer,
	"subtotal_cents" integer NOT NULL,
	"total_cents" integer,
	"backfilled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "unpaid_closures_money_valid" CHECK ("unpaid_closures"."subtotal_cents" > 0 AND ("unpaid_closures"."total_cents" IS NULL OR "unpaid_closures"."total_cents" >= "unpaid_closures"."subtotal_cents"))
);
--> statement-breakpoint
ALTER TABLE "bill_method_changes" ADD CONSTRAINT "bill_method_changes_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_method_changes" ADD CONSTRAINT "bill_method_changes_changed_by_staff_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unpaid_closures" ADD CONSTRAINT "unpaid_closures_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unpaid_closures" ADD CONSTRAINT "unpaid_closures_session_id_table_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."table_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unpaid_closures" ADD CONSTRAINT "unpaid_closures_closed_by_staff_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bill_method_changes_bill_key_uq" ON "bill_method_changes" USING btree ("bill_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "unpaid_closures_session_uq" ON "unpaid_closures" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "unpaid_closures_branch_idx" ON "unpaid_closures" USING btree ("branch_id","closed_at");--> statement-breakpoint
-- 上线之前不收款关掉、而且还欠着钱的桌：补一行，日结上照实写「当时没记录」。是谁、含费用的合计不知道，只有菜品金额能从订单算出来。
INSERT INTO "unpaid_closures" ("brand_id", "branch_id", "session_id", "table_code", "closed_at", "subtotal_cents", "backfilled")
SELECT s."brand_id", s."branch_id", s."id", t."code", s."closed_at", x."owed", true
FROM "table_sessions" s
JOIN "dining_tables" t ON t."id" = s."table_id"
CROSS JOIN LATERAL (
	SELECT coalesce(sum(l."unit_price_cents" * (l."quantity" - coalesce((SELECT sum(c."quantity") FROM "order_line_cancellations" c WHERE c."line_id" = l."id"), 0))), 0)::int AS "owed"
	FROM "order_batches" b JOIN "order_lines" l ON l."batch_id" = b."id"
	WHERE b."session_id" = s."id"
) x
WHERE s."closed_at" IS NOT NULL AND x."owed" > 0
	AND NOT EXISTS (SELECT 1 FROM "bills" p WHERE p."session_id" = s."id" AND p."status" = 'paid');
