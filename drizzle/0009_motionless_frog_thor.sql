ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_purchase_contribution_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "command_result" jsonb;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_purchase_contribution_check" CHECK ((
        (
          "ledger_entry"."type" = 'PURCHASE_CONTRIBUTION'
          and "ledger_entry"."item_price_minor_units" > 0
          and "ledger_entry"."currency" is not null
          and "ledger_entry"."conversion_rate_stars" > 0
          and "ledger_entry"."conversion_rate_minor_units" > 0
          and "ledger_entry"."rounded_value_minor_units" >= 0
          and "ledger_entry"."rounded_value_minor_units" <= "ledger_entry"."item_price_minor_units"
          and "ledger_entry"."command_result" is not null
        )
        or (
          "ledger_entry"."type" <> 'PURCHASE_CONTRIBUTION'
          and "ledger_entry"."item_price_minor_units" is null
          and "ledger_entry"."currency" is null
          and "ledger_entry"."conversion_rate_stars" is null
          and "ledger_entry"."conversion_rate_minor_units" is null
          and "ledger_entry"."rounded_value_minor_units" is null
          and "ledger_entry"."command_result" is null
        )
      ));