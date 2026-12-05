CREATE TABLE "household" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_guardian_id" text NOT NULL,
	"name" text NOT NULL,
	"time_zone" text NOT NULL,
	"bank_day" integer NOT NULL,
	"currency" text NOT NULL,
	"conversion_rate_stars" integer NOT NULL,
	"conversion_rate_minor_units" integer NOT NULL,
	"award_warning_threshold" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "household" ADD CONSTRAINT "household_owner_guardian_id_user_id_fk" FOREIGN KEY ("owner_guardian_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "household_owner_guardian_id_idx" ON "household" USING btree ("owner_guardian_id");