ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_type_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_star_delta_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "item_price_minor_units" integer;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "conversion_rate_stars" integer;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "conversion_rate_minor_units" integer;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "rounded_value_minor_units" integer;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_purchase_contribution_check" CHECK ((
        (
          "ledger_entry"."type" = 'PURCHASE_CONTRIBUTION'
          and "ledger_entry"."item_price_minor_units" > 0
          and "ledger_entry"."currency" is not null
          and "ledger_entry"."conversion_rate_stars" > 0
          and "ledger_entry"."conversion_rate_minor_units" > 0
          and "ledger_entry"."rounded_value_minor_units" > 0
          and "ledger_entry"."rounded_value_minor_units" <= "ledger_entry"."item_price_minor_units"
        )
        or (
          "ledger_entry"."type" <> 'PURCHASE_CONTRIBUTION'
          and "ledger_entry"."item_price_minor_units" is null
          and "ledger_entry"."currency" is null
          and "ledger_entry"."conversion_rate_stars" is null
          and "ledger_entry"."conversion_rate_minor_units" is null
          and "ledger_entry"."rounded_value_minor_units" is null
        )
      ));--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_type_check" CHECK ("ledger_entry"."type" in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION'));--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_star_delta_check" CHECK ((
        ("ledger_entry"."type" = 'STAR_AWARD' and "ledger_entry"."star_delta" > 0)
        or ("ledger_entry"."type" = 'REDEMPTION_RESERVED' and "ledger_entry"."star_delta" < 0)
        or ("ledger_entry"."type" = 'REDEMPTION_FULFILLED' and "ledger_entry"."star_delta" = 0)
        or ("ledger_entry"."type" = 'REDEMPTION_CANCELLED' and "ledger_entry"."star_delta" > 0)
        or ("ledger_entry"."type" = 'PURCHASE_CONTRIBUTION' and "ledger_entry"."star_delta" < 0)
      ));