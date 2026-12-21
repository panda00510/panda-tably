CREATE TABLE "reservation_rules" (
	"branch_id" integer PRIMARY KEY NOT NULL,
	"brand_id" integer DEFAULT 1 NOT NULL,
	"slot_minutes" integer DEFAULT 30 NOT NULL,
	"duration_minutes" integer DEFAULT 90 NOT NULL,
	"min_lead_minutes" integer DEFAULT 60 NOT NULL,
	"max_days_ahead" integer DEFAULT 30 NOT NULL,
	"min_party" integer DEFAULT 1 NOT NULL,
	"max_party" integer DEFAULT 10 NOT NULL,
	"turnover_minutes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservation_rules_slot" CHECK ("reservation_rules"."slot_minutes" BETWEEN 5 AND 240),
	CONSTRAINT "reservation_rules_duration" CHECK ("reservation_rules"."duration_minutes" BETWEEN 15 AND 480),
	CONSTRAINT "reservation_rules_lead" CHECK ("reservation_rules"."min_lead_minutes" BETWEEN 0 AND 10080),
	CONSTRAINT "reservation_rules_window" CHECK ("reservation_rules"."max_days_ahead" BETWEEN 0 AND 365),
	CONSTRAINT "reservation_rules_party" CHECK ("reservation_rules"."min_party" BETWEEN 1 AND 100 AND "reservation_rules"."max_party" BETWEEN "reservation_rules"."min_party" AND 100),
	CONSTRAINT "reservation_rules_turnover" CHECK ("reservation_rules"."turnover_minutes" BETWEEN 0 AND 120)
);
--> statement-breakpoint
ALTER TABLE "reservation_rules" ADD CONSTRAINT "reservation_rules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;