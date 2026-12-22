CREATE TABLE "service_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"session_id" integer NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"resolved_by" integer,
	CONSTRAINT "service_requests_kind_valid" CHECK ("service_requests"."kind" IN ('water', 'help', 'bill')),
	CONSTRAINT "service_requests_resolution_valid" CHECK ("service_requests"."resolution" IS NULL OR "service_requests"."resolution" IN ('done', 'cancelled', 'closed')),
	CONSTRAINT "service_requests_resolved_match" CHECK (("service_requests"."resolved_at" IS NULL) = ("service_requests"."resolution" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "table_sessions" ADD COLUMN "guest_key" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_session_id_table_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."table_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_resolved_by_staff_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "service_requests_one_open_uq" ON "service_requests" USING btree ("session_id","kind") WHERE "service_requests"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "service_requests_session_idx" ON "service_requests" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "service_requests_branch_open_idx" ON "service_requests" USING btree ("branch_id") WHERE "service_requests"."resolved_at" IS NULL;