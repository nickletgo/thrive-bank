CREATE TABLE "child_profile" (
	"id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"display_name" text NOT NULL,
	"normalized_display_name" text NOT NULL,
	"archived_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "child_profile" ADD CONSTRAINT "child_profile_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "child_profile_household_id_idx" ON "child_profile" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "child_profile_household_normalized_name_unique" ON "child_profile" USING btree ("household_id","normalized_display_name");