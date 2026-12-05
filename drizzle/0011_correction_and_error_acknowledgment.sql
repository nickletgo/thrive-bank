ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_type_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_star_delta_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "corrected_entry_id" text;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_corrected_entry_id_ledger_entry_id_fk" FOREIGN KEY ("corrected_entry_id") REFERENCES "public"."ledger_entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entry_corrected_entry_id_unique" ON "ledger_entry" USING btree ("corrected_entry_id");--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_corrected_entry_id_check" CHECK ((
        ("ledger_entry"."type" in ('CORRECTION', 'ERROR_ACKNOWLEDGMENT') and "ledger_entry"."corrected_entry_id" is not null)
        or ("ledger_entry"."type" not in ('CORRECTION', 'ERROR_ACKNOWLEDGMENT') and "ledger_entry"."corrected_entry_id" is null)
      ));--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_type_check" CHECK ("ledger_entry"."type" in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION', 'CORRECTION', 'ERROR_ACKNOWLEDGMENT'));--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_star_delta_check" CHECK ((
        ("ledger_entry"."type" = 'STAR_AWARD' and "ledger_entry"."star_delta" > 0)
        or ("ledger_entry"."type" = 'REDEMPTION_RESERVED' and "ledger_entry"."star_delta" < 0)
        or ("ledger_entry"."type" = 'REDEMPTION_FULFILLED' and "ledger_entry"."star_delta" = 0)
        or ("ledger_entry"."type" = 'REDEMPTION_CANCELLED' and "ledger_entry"."star_delta" > 0)
        or ("ledger_entry"."type" = 'PURCHASE_CONTRIBUTION' and "ledger_entry"."star_delta" < 0)
        or ("ledger_entry"."type" = 'CORRECTION' and "ledger_entry"."star_delta" <> 0)
        or ("ledger_entry"."type" = 'ERROR_ACKNOWLEDGMENT' and "ledger_entry"."star_delta" = 0)
      ));