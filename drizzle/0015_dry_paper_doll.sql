ALTER TABLE "household" ADD COLUMN "ledger_change_sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "household" ADD COLUMN "command_change_sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "change_sequence" integer;--> statement-breakpoint
ALTER TABLE "offline_command_outcome" ADD COLUMN "change_sequence" integer;--> statement-breakpoint
ALTER TABLE "ledger_entry" DISABLE TRIGGER "ledger_entry_reject_update_delete";--> statement-breakpoint
UPDATE "ledger_entry"
SET "change_sequence" = "sequence";--> statement-breakpoint
ALTER TABLE "ledger_entry" ENABLE TRIGGER "ledger_entry_reject_update_delete";--> statement-breakpoint
UPDATE "offline_command_outcome"
SET "change_sequence" = "sequence";--> statement-breakpoint
UPDATE "household"
SET
	"ledger_change_sequence" = (
		SELECT coalesce(max("change_sequence"), 0)
		FROM "ledger_entry"
		WHERE "ledger_entry"."household_id" = "household"."id"
	),
	"command_change_sequence" = (
		SELECT coalesce(max("change_sequence"), 0)
		FROM "offline_command_outcome"
		WHERE "offline_command_outcome"."household_id" = "household"."id"
	);--> statement-breakpoint
ALTER TABLE "ledger_entry" ALTER COLUMN "change_sequence" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "offline_command_outcome" ALTER COLUMN "change_sequence" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entry_household_change_sequence_unique" ON "ledger_entry" USING btree ("household_id","change_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "offline_command_outcome_household_change_sequence_unique" ON "offline_command_outcome" USING btree ("household_id","change_sequence");