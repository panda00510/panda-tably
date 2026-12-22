CREATE TABLE "branch_setup" (
	"branch_id" integer PRIMARY KEY NOT NULL,
	"brand_id" integer DEFAULT 1 NOT NULL,
	"rules_reviewed_at" timestamp with time zone,
	"tax_reviewed_at" timestamp with time zone,
	"qr_printed_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "branch_setup" ADD CONSTRAINT "branch_setup_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- 已经在营业的门店（有营业时段、也有桌台）早就在用现有的规则、税费和二维码：全部视为已确认，不再显示「准备 N/7」。
INSERT INTO "branch_setup" ("branch_id", "brand_id", "rules_reviewed_at", "tax_reviewed_at", "qr_printed_at", "dismissed_at")
SELECT b."id", b."brand_id", now(), now(), now(), now() FROM "branches" b
WHERE EXISTS (SELECT 1 FROM "branch_hours" h WHERE h."branch_id" = b."id")
  AND EXISTS (SELECT 1 FROM "dining_tables" t WHERE t."branch_id" = b."id");
