CREATE TABLE "bank_day_completion" (
	"id" text PRIMARY KEY NOT NULL,
	"command_id" text NOT NULL,
	"household_id" text NOT NULL,
	"child_profile_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"scheduled_for" timestamp NOT NULL,
	"review_started_at" timestamp NOT NULL,
	"choice" text NOT NULL,
	"redemption_id" text,
	"request_signature" text NOT NULL,
	"completed_at" timestamp NOT NULL,
	CONSTRAINT "bank_day_completion_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "bank_day_completion_choice_check" CHECK ("bank_day_completion"."choice" in ('KEEP', 'REDEEM')),
	CONSTRAINT "bank_day_completion_redemption_check" CHECK ((
        ("bank_day_completion"."choice" = 'KEEP' and "bank_day_completion"."redemption_id" is null)
        or ("bank_day_completion"."choice" = 'REDEEM' and "bank_day_completion"."redemption_id" is not null)
      ))
);
--> statement-breakpoint
ALTER TABLE "bank_day_completion" ADD CONSTRAINT "bank_day_completion_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_day_completion" ADD CONSTRAINT "bank_day_completion_child_profile_id_child_profile_id_fk" FOREIGN KEY ("child_profile_id") REFERENCES "public"."child_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_day_completion" ADD CONSTRAINT "bank_day_completion_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_day_completion" ADD CONSTRAINT "bank_day_completion_redemption_id_redemption_id_fk" FOREIGN KEY ("redemption_id") REFERENCES "public"."redemption"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_day_completion_household_id_idx" ON "bank_day_completion" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "bank_day_completion_child_profile_id_idx" ON "bank_day_completion" USING btree ("child_profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_day_completion_child_scheduled_unique" ON "bank_day_completion" USING btree ("child_profile_id","scheduled_for");