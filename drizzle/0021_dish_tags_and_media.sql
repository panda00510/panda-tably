CREATE TABLE "media_assets" (
	"brand_id" integer DEFAULT 1 NOT NULL,
	"hash" text NOT NULL,
	"data" "bytea" NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_assets_brand_id_hash_pk" PRIMARY KEY("brand_id","hash"),
	CONSTRAINT "media_assets_hash_hex" CHECK ("media_assets"."hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "spice_level" smallint;--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "allergens" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_spice_range" CHECK ("menu_items"."spice_level" IS NULL OR "menu_items"."spice_level" BETWEEN 0 AND 3);