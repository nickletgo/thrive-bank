CREATE TABLE "household_deletion_receipt" (
	"household_id" text PRIMARY KEY NOT NULL,
	"guardian_id" text NOT NULL,
	"command_id" text NOT NULL,
	"request_digest" text NOT NULL,
	CONSTRAINT "household_deletion_receipt_command_id_unique" UNIQUE("command_id")
);
--> statement-breakpoint
ALTER TABLE "household_deletion_receipt" ADD CONSTRAINT "household_deletion_receipt_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reject_ledger_entry_mutation() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
		AND NOT EXISTS (SELECT 1 FROM household WHERE id = OLD.household_id) THEN
		RETURN OLD;
	END IF;
	RAISE EXCEPTION 'ledger entries are append-only';
END;
$$ LANGUAGE plpgsql;