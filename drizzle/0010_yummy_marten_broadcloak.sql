CREATE TABLE "purchase_contribution_command" (
	"command_id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"child_profile_id" text NOT NULL,
	"ledger_entry_id" text NOT NULL,
	"request_signature" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_contribution_command_ledger_entry_id_unique" UNIQUE("ledger_entry_id")
);
--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_purchase_contribution_check";--> statement-breakpoint
ALTER TABLE "purchase_contribution_command" ADD CONSTRAINT "purchase_contribution_command_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_contribution_command" ADD CONSTRAINT "purchase_contribution_command_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_contribution_command" ADD CONSTRAINT "purchase_contribution_command_child_profile_id_child_profile_id_fk" FOREIGN KEY ("child_profile_id") REFERENCES "public"."child_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_contribution_command" ADD CONSTRAINT "purchase_contribution_command_ledger_entry_id_ledger_entry_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_contribution_command_household_id_idx" ON "purchase_contribution_command" USING btree ("household_id");--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP COLUMN "command_result";--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_purchase_contribution_check" CHECK ((
        (
          "ledger_entry"."type" = 'PURCHASE_CONTRIBUTION'
          and "ledger_entry"."item_price_minor_units" > 0
          and "ledger_entry"."currency" is not null
          and "ledger_entry"."conversion_rate_stars" > 0
          and "ledger_entry"."conversion_rate_minor_units" > 0
          and "ledger_entry"."rounded_value_minor_units" >= 0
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
      ));