CREATE TABLE "table_sessions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "table_sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"table_id" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"party_size" integer,
	"block_id" integer,
	"opened_by" integer,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "table_sessions_status_valid" CHECK ("table_sessions"."status" IN ('open', 'closed', 'cleared')),
	CONSTRAINT "table_sessions_times_match_status" CHECK (("table_sessions"."status" = 'open' AND "table_sessions"."closed_at" IS NULL AND "table_sessions"."cleared_at" IS NULL)
        OR ("table_sessions"."status" = 'closed' AND "table_sessions"."closed_at" IS NOT NULL AND "table_sessions"."cleared_at" IS NULL)
        OR ("table_sessions"."status" = 'cleared' AND "table_sessions"."closed_at" IS NOT NULL AND "table_sessions"."cleared_at" IS NOT NULL)),
	CONSTRAINT "table_sessions_party_size_valid" CHECK ("table_sessions"."party_size" IS NULL OR "table_sessions"."party_size" BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_table_id_dining_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."dining_tables"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_block_id_table_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."table_blocks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_opened_by_staff_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "table_sessions_one_live_per_table_uq" ON "table_sessions" USING btree ("table_id") WHERE "table_sessions"."status" IN ('open', 'closed');--> statement-breakpoint
CREATE INDEX "table_sessions_table_idx" ON "table_sessions" USING btree ("table_id","opened_at");--> statement-breakpoint
CREATE INDEX "table_sessions_branch_live_idx" ON "table_sessions" USING btree ("branch_id") WHERE "table_sessions"."status" IN ('open', 'closed');