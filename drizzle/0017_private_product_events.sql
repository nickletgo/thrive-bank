CREATE TABLE "product_event" (
	"id" serial PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"type" text NOT NULL,
	"outcome" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	CONSTRAINT "product_event_type_check" CHECK ("product_event"."type" in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION', 'CORRECTION', 'ERROR_ACKNOWLEDGMENT', 'BANK_DAY_COMPLETED')),
	CONSTRAINT "product_event_outcome_check" CHECK ("product_event"."outcome" = 'ACCEPTED')
);
--> statement-breakpoint
ALTER TABLE "product_event" ADD CONSTRAINT "product_event_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_event_household_occurred_at_idx" ON "product_event" USING btree ("household_id","occurred_at");--> statement-breakpoint
CREATE INDEX "product_event_occurred_at_idx" ON "product_event" USING btree ("occurred_at");