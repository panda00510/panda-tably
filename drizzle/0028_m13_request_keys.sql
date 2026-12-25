CREATE TABLE "service_request_marks" (
	"brand_id" integer DEFAULT 1 NOT NULL,
	"session_id" integer NOT NULL,
	"kind" text NOT NULL,
	"client_id" text NOT NULL,
	"seq" integer NOT NULL,
	CONSTRAINT "service_request_marks_session_id_kind_client_id_pk" PRIMARY KEY("session_id","kind","client_id")
);
--> statement-breakpoint
ALTER TABLE "table_sessions" ADD COLUMN "request_key" text;--> statement-breakpoint
ALTER TABLE "service_request_marks" ADD CONSTRAINT "service_request_marks_session_id_table_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."table_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "table_sessions_branch_request_key_uq" ON "table_sessions" USING btree ("brand_id","branch_id","request_key");