CREATE TABLE "bills" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bills_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"session_id" integer NOT NULL,
	"order_type" text NOT NULL,
	"table_code" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"lines" jsonb NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"charges" jsonb NOT NULL,
	"total_cents" integer NOT NULL,
	"payment_method" text,
	"paid_at" timestamp with time zone,
	"paid_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bills_status_valid" CHECK ("bills"."status" IN ('open', 'paid')),
	CONSTRAINT "bills_order_type_valid" CHECK ("bills"."order_type" IN ('dine_in', 'takeaway')),
	CONSTRAINT "bills_method_valid" CHECK ("bills"."payment_method" IS NULL OR "bills"."payment_method" IN ('cash', 'card', 'other')),
	CONSTRAINT "bills_paid_match" CHECK (("bills"."status" = 'paid' AND "bills"."paid_at" IS NOT NULL AND "bills"."payment_method" IS NOT NULL) OR ("bills"."status" = 'open' AND "bills"."paid_at" IS NULL AND "bills"."payment_method" IS NULL)),
	CONSTRAINT "bills_money_valid" CHECK ("bills"."subtotal_cents" >= 0 AND "bills"."total_cents" >= "bills"."subtotal_cents")
);
--> statement-breakpoint
CREATE TABLE "tax_rules" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tax_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"order_type" text NOT NULL,
	"seq" integer NOT NULL,
	"name" text NOT NULL,
	"rate_bp" integer NOT NULL,
	"cascading" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_rules_order_type_valid" CHECK ("tax_rules"."order_type" IN ('dine_in', 'takeaway')),
	CONSTRAINT "tax_rules_rate_bp_valid" CHECK ("tax_rules"."rate_bp" BETWEEN 0 AND 10000),
	CONSTRAINT "tax_rules_seq_valid" CHECK ("tax_rules"."seq" >= 1),
	CONSTRAINT "tax_rules_name_valid" CHECK (length(btrim("tax_rules"."name")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_session_id_table_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."table_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_paid_by_staff_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rules" ADD CONSTRAINT "tax_rules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bills_session_uq" ON "bills" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "bills_branch_status_idx" ON "bills" USING btree ("branch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_rules_branch_type_seq_uq" ON "tax_rules" USING btree ("branch_id","order_type","seq");--> statement-breakpoint
-- 回填：给已有门店补默认税费（新加坡）。堂食：Service Charge 10%（不级联）→ GST 9%（级联，基数含 SC）；外带：GST 9%（级联）。
-- 新建门店由 app 层调 seedDefaultTaxRules 补；这里只处理迁移时已存在的门店。
INSERT INTO "tax_rules" ("brand_id", "branch_id", "order_type", "seq", "name", "rate_bp", "cascading")
SELECT b."brand_id", b."id", d."order_type", d."seq", d."name", d."rate_bp", d."cascading"
FROM "branches" b
CROSS JOIN (VALUES
	('dine_in', 1, 'Service Charge', 1000, false),
	('dine_in', 2, 'GST', 900, true),
	('takeaway', 1, 'GST', 900, true)
) AS d("order_type", "seq", "name", "rate_bp", "cascading");
