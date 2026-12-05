CREATE TABLE "star_award_preset" (
	"id" text PRIMARY KEY NOT NULL,
	"child_profile_id" text NOT NULL,
	"amount" integer NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "star_award_preset_positive_amount" CHECK ("star_award_preset"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "star_award_preset" ADD CONSTRAINT "star_award_preset_child_profile_id_child_profile_id_fk" FOREIGN KEY ("child_profile_id") REFERENCES "public"."child_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "star_award_preset_child_profile_id_idx" ON "star_award_preset" USING btree ("child_profile_id");