CREATE TABLE "waitlist_entries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "waitlist_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"business_date" date NOT NULL,
	"name" text NOT NULL,
	"party_size" integer NOT NULL,
	"phone" text,
	"note" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"quoted_minutes" integer,
	"table_id" integer,
	"session_id" integer,
	"client_key" text NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_status_valid" CHECK ("waitlist_entries"."status" IN ('waiting', 'seated', 'left')),
	CONSTRAINT "waitlist_party_valid" CHECK ("waitlist_entries"."party_size" BETWEEN 1 AND 100),
	CONSTRAINT "waitlist_name_len" CHECK (char_length("waitlist_entries"."name") BETWEEN 1 AND 80),
	CONSTRAINT "waitlist_note_len" CHECK ("waitlist_entries"."note" IS NULL OR char_length("waitlist_entries"."note") <= 200)
);
--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_table_id_dining_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."dining_tables"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_session_id_table_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."table_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_client_key_uq" ON "waitlist_entries" USING btree ("brand_id","client_key");--> statement-breakpoint
CREATE INDEX "waitlist_branch_date_idx" ON "waitlist_entries" USING btree ("branch_id","business_date");