ALTER TABLE "bank_day_completion" ADD COLUMN "result" jsonb NOT NULL DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "bank_day_completion" ALTER COLUMN "result" DROP DEFAULT;