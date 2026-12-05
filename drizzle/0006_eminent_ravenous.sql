CREATE TABLE "catalog_command" (
	"command_id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"guardian_id" text NOT NULL,
	"reward_id" text NOT NULL,
	"request_signature" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_reward" (
	"id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"name" text NOT NULL,
	"current_price" integer NOT NULL,
	"scheduled_change_type" text,
	"scheduled_price" integer,
	"scheduled_effective_at" timestamp,
	"suspended_at" timestamp,
	"removed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_reward_current_price_check" CHECK ("catalog_reward"."current_price" > 0),
	CONSTRAINT "catalog_reward_scheduled_change_check" CHECK ((
        ("catalog_reward"."scheduled_change_type" is null and "catalog_reward"."scheduled_price" is null and "catalog_reward"."scheduled_effective_at" is null)
        or ("catalog_reward"."scheduled_change_type" = 'PRICE_CHANGE' and "catalog_reward"."scheduled_price" > 0 and "catalog_reward"."scheduled_effective_at" is not null)
        or ("catalog_reward"."scheduled_change_type" = 'REMOVAL' and "catalog_reward"."scheduled_price" is null and "catalog_reward"."scheduled_effective_at" is not null)
      ))
);
--> statement-breakpoint
ALTER TABLE "catalog_command" ADD CONSTRAINT "catalog_command_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_command" ADD CONSTRAINT "catalog_command_guardian_id_user_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_reward" ADD CONSTRAINT "catalog_reward_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_command_household_id_idx" ON "catalog_command" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "catalog_reward_household_id_idx" ON "catalog_reward" USING btree ("household_id");