CREATE TABLE "dining_areas" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dining_areas_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"name" jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dining_areas_id_branch_uq" UNIQUE("id","branch_id")
);
--> statement-breakpoint
CREATE TABLE "dining_tables" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dining_tables_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"area_id" integer NOT NULL,
	"code" text NOT NULL,
	"capacity_min" integer DEFAULT 1 NOT NULL,
	"capacity_max" integer NOT NULL,
	"qr_token" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dining_tables_capacity" CHECK ("dining_tables"."capacity_min" >= 1 AND "dining_tables"."capacity_max" >= "dining_tables"."capacity_min")
);
--> statement-breakpoint
CREATE TABLE "table_blocks" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "table_blocks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"table_id" integer NOT NULL,
	"during" "tstzrange" NOT NULL,
	"source" text NOT NULL,
	"ref_id" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "table_blocks_source_valid" CHECK ("table_blocks"."source" IN ('reservation', 'walk_in')),
	CONSTRAINT "table_blocks_during_valid" CHECK (NOT isempty("table_blocks"."during") AND NOT lower_inf("table_blocks"."during") AND NOT upper_inf("table_blocks"."during") AND lower_inc("table_blocks"."during") AND NOT upper_inc("table_blocks"."during"))
);
--> statement-breakpoint
ALTER TABLE "dining_areas" ADD CONSTRAINT "dining_areas_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_area_branch_fk" FOREIGN KEY ("area_id","branch_id") REFERENCES "public"."dining_areas"("id","branch_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_blocks" ADD CONSTRAINT "table_blocks_table_id_dining_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."dining_tables"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dining_areas_branch_idx" ON "dining_areas" USING btree ("branch_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "dining_tables_qr_token_uq" ON "dining_tables" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "dining_tables_branch_code_uq" ON "dining_tables" USING btree ("branch_id","code") WHERE "dining_tables"."is_active";--> statement-breakpoint
CREATE INDEX "dining_tables_area_idx" ON "dining_tables" USING btree ("area_id");--> statement-breakpoint
CREATE INDEX "table_blocks_table_idx" ON "table_blocks" USING btree ("table_id");