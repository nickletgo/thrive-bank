CREATE TABLE "offline_command_outcome" (
	"command_id" text PRIMARY KEY NOT NULL,
	"sequence" serial NOT NULL,
	"household_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"type" text NOT NULL,
	"causal_predecessor_ids" jsonb NOT NULL,
	"request_signature" text NOT NULL,
	"status" text NOT NULL,
	"response_status" integer NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "offline_command_outcome_sequence_unique" UNIQUE("sequence"),
	CONSTRAINT "offline_command_outcome_status_check" CHECK ("offline_command_outcome"."status" in ('ACCEPTED', 'REJECTED'))
);
--> statement-breakpoint
ALTER TABLE "offline_command_outcome" ADD CONSTRAINT "offline_command_outcome_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_command_outcome" ADD CONSTRAINT "offline_command_outcome_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offline_command_outcome_household_sequence_idx" ON "offline_command_outcome" USING btree ("household_id","sequence");