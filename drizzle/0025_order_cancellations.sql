CREATE TABLE "order_line_cancellations" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "order_line_cancellations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brand_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer NOT NULL,
	"line_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"served" boolean NOT NULL,
	"cancelled_by" integer,
	"cancelled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_key" text NOT NULL,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "order_line_cancellations_quantity_valid" CHECK ("order_line_cancellations"."quantity" BETWEEN 1 AND 20),
	CONSTRAINT "order_line_cancellations_reason_valid" CHECK ("order_line_cancellations"."reason" IN ('changed_mind', 'wrong_order', 'sold_out', 'dish_problem', 'other')),
	CONSTRAINT "order_line_cancellations_note_valid" CHECK ("order_line_cancellations"."note" IS NULL OR char_length("order_line_cancellations"."note") <= 100)
);
--> statement-breakpoint
ALTER TABLE "order_batches" ADD COLUMN "placed_by" integer;--> statement-breakpoint
ALTER TABLE "order_line_cancellations" ADD CONSTRAINT "order_line_cancellations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line_cancellations" ADD CONSTRAINT "order_line_cancellations_line_id_order_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."order_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line_cancellations" ADD CONSTRAINT "order_line_cancellations_cancelled_by_staff_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_line_cancellations_line_key_uq" ON "order_line_cancellations" USING btree ("line_id","request_key");--> statement-breakpoint
CREATE INDEX "order_line_cancellations_branch_idx" ON "order_line_cancellations" USING btree ("branch_id","cancelled_at");--> statement-breakpoint
CREATE INDEX "order_line_cancellations_unseen_idx" ON "order_line_cancellations" USING btree ("branch_id","line_id") WHERE "order_line_cancellations"."acknowledged_at" IS NULL AND NOT "order_line_cancellations"."served";--> statement-breakpoint
ALTER TABLE "order_batches" ADD CONSTRAINT "order_batches_placed_by_staff_users_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- 退掉的总份数不能超过点的份数（D34）。写成触发器：任何写入路径都绕不过去。先锁订单行，两个并发插入因此串行。
CREATE FUNCTION order_line_cancellations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ordered integer;
  cancelled integer;
BEGIN
  SELECT quantity INTO ordered FROM order_lines WHERE id = NEW.line_id FOR UPDATE;
  SELECT coalesce(sum(quantity), 0) INTO cancelled FROM order_line_cancellations WHERE line_id = NEW.line_id AND id <> NEW.id;
  IF cancelled + NEW.quantity > ordered THEN
    RAISE EXCEPTION 'cancelled quantity % exceeds ordered quantity %', cancelled + NEW.quantity, ordered
      USING ERRCODE = 'check_violation', CONSTRAINT = 'order_line_cancellations_within_ordered';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER order_line_cancellations_guard BEFORE INSERT OR UPDATE OF quantity, line_id ON order_line_cancellations
  FOR EACH ROW EXECUTE FUNCTION order_line_cancellations_guard();
