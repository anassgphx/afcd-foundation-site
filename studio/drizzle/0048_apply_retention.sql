ALTER TABLE "apply_calls" ADD COLUMN "retention_months" integer DEFAULT 12 NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_calls" ADD COLUMN "retention" jsonb DEFAULT '{}'::jsonb NOT NULL;