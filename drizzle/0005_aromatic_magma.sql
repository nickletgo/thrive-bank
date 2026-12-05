CREATE TABLE "ledger_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"sequence" serial NOT NULL,
	"household_id" text NOT NULL,
	"child_profile_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"command_id" text NOT NULL,
	"type" text NOT NULL,
	"star_delta" integer NOT NULL,
	"available_stars_after" integer NOT NULL,
	"note" text NOT NULL,
	"accepted_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entry_sequence_unique" UNIQUE("sequence"),
	CONSTRAINT "ledger_entry_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "ledger_entry_type_check" CHECK ("ledger_entry"."type" in ('STAR_AWARD')),
	CONSTRAINT "ledger_entry_star_delta_check" CHECK ("ledger_entry"."star_delta" > 0),
	CONSTRAINT "ledger_entry_available_stars_after_check" CHECK ("ledger_entry"."available_stars_after" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_child_profile_id_child_profile_id_fk" FOREIGN KEY ("child_profile_id") REFERENCES "public"."child_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entry_household_sequence_idx" ON "ledger_entry" USING btree ("household_id","sequence");--> statement-breakpoint
CREATE INDEX "ledger_entry_child_profile_id_idx" ON "ledger_entry" USING btree ("child_profile_id");--> statement-breakpoint
CREATE FUNCTION reject_ledger_entry_mutation() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
		RETURN OLD;
	END IF;
	RAISE EXCEPTION 'ledger entries are append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER ledger_entry_reject_update_delete
BEFORE UPDATE OR DELETE ON "ledger_entry"
FOR EACH ROW EXECUTE FUNCTION reject_ledger_entry_mutation();