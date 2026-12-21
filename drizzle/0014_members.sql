CREATE TABLE "members" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "members_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"locale" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "members_phone_e164" CHECK ("members"."phone" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "members_brand_phone_uq" ON "members" USING btree ("brand_id","phone");--> statement-breakpoint
CREATE INDEX "members_last_seen_idx" ON "members" USING btree ("brand_id","last_seen_at");--> statement-breakpoint
-- 回填：每个有预订的手机号建一个会员。姓名 / 语种取该号最近一次预订的；first/last_seen_at 取最早 / 最晚的预订创建时间。
-- 只回填格式合法的 E.164（订座入口一直做归一，正常数据都合法）；ON CONFLICT DO NOTHING，重复执行安全。
INSERT INTO "members" ("brand_id", "phone", "name", "locale", "first_seen_at", "last_seen_at")
SELECT DISTINCT ON (r."brand_id", r."phone")
	r."brand_id", r."phone", r."guest_name", r."locale",
	min(r."created_at") OVER (PARTITION BY r."brand_id", r."phone"),
	max(r."created_at") OVER (PARTITION BY r."brand_id", r."phone")
FROM "reservations" r
WHERE r."phone" ~ '^\+[1-9][0-9]{7,14}$'
ORDER BY r."brand_id", r."phone", r."created_at" DESC, r."id" DESC
ON CONFLICT ("brand_id", "phone") DO NOTHING;
