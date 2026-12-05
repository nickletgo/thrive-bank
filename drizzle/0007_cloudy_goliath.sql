CREATE TABLE "redemption" (
	"id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"child_profile_id" text NOT NULL,
	"catalog_reward_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"reward_name" text NOT NULL,
	"price" integer NOT NULL,
	"status" text NOT NULL,
	"fulfillment_note" text,
	"fulfilled_by_guardian_id" text,
	"cancellation_reason" text,
	"cancelled_by_guardian_id" text,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "redemption_price_check" CHECK ("redemption"."price" > 0),
	CONSTRAINT "redemption_status_check" CHECK ("redemption"."status" in ('PENDING', 'FULFILLED', 'CANCELLED')),
	CONSTRAINT "redemption_status_fields_check" CHECK ((
        (
          "redemption"."status" = 'PENDING'
          and "redemption"."fulfillment_note" is null
          and "redemption"."fulfilled_by_guardian_id" is null
          and "redemption"."cancellation_reason" is null
          and "redemption"."cancelled_by_guardian_id" is null
          and "redemption"."resolved_at" is null
        )
        or (
          "redemption"."status" = 'FULFILLED'
          and "redemption"."fulfilled_by_guardian_id" is not null
          and "redemption"."cancellation_reason" is null
          and "redemption"."cancelled_by_guardian_id" is null
          and "redemption"."resolved_at" is not null
        )
        or (
          "redemption"."status" = 'CANCELLED'
          and "redemption"."fulfillment_note" is null
          and "redemption"."fulfilled_by_guardian_id" is null
          and "redemption"."cancellation_reason" is not null
          and "redemption"."cancelled_by_guardian_id" is not null
          and "redemption"."resolved_at" is not null
        )
      ))
);
--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_type_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_star_delta_check";--> statement-breakpoint
ALTER TABLE "ledger_entry" ALTER COLUMN "note" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_reward" ADD COLUMN "active_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "redemption_id" text;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_child_profile_id_child_profile_id_fk" FOREIGN KEY ("child_profile_id") REFERENCES "public"."child_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_catalog_reward_id_catalog_reward_id_fk" FOREIGN KEY ("catalog_reward_id") REFERENCES "public"."catalog_reward"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_fulfilled_by_guardian_id_user_id_fk" FOREIGN KEY ("fulfilled_by_guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption" ADD CONSTRAINT "redemption_cancelled_by_guardian_id_user_id_fk" FOREIGN KEY ("cancelled_by_guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "redemption_household_id_idx" ON "redemption" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "redemption_child_profile_id_idx" ON "redemption" USING btree ("child_profile_id");--> statement-breakpoint
CREATE INDEX "redemption_child_profile_status_idx" ON "redemption" USING btree ("child_profile_id","status");--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_redemption_id_redemption_id_fk" FOREIGN KEY ("redemption_id") REFERENCES "public"."redemption"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entry_redemption_id_idx" ON "ledger_entry" USING btree ("redemption_id");--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_note_check" CHECK ("ledger_entry"."type" = 'REDEMPTION_FULFILLED' or "ledger_entry"."note" is not null);--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_type_check" CHECK ("ledger_entry"."type" in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED'));--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_star_delta_check" CHECK ((
        ("ledger_entry"."type" = 'STAR_AWARD' and "ledger_entry"."star_delta" > 0)
        or ("ledger_entry"."type" = 'REDEMPTION_RESERVED' and "ledger_entry"."star_delta" < 0)
        or ("ledger_entry"."type" = 'REDEMPTION_FULFILLED' and "ledger_entry"."star_delta" = 0)
        or ("ledger_entry"."type" = 'REDEMPTION_CANCELLED' and "ledger_entry"."star_delta" > 0)
      ));