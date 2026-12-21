ALTER TABLE "reservation_rules" ALTER COLUMN "turnover_minutes" SET DEFAULT 10;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "public_code" text DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24) NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reservations_public_code_uq" ON "reservations" USING btree ("public_code");--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_note_len" CHECK ("reservations"."note" IS NULL OR char_length("reservations"."note") <= 200);