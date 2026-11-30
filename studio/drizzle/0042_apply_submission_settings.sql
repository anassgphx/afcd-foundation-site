ALTER TABLE "apply_calls" ADD COLUMN "max_applications" integer;--> statement-breakpoint
ALTER TABLE "apply_calls" ADD COLUMN "one_per_email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_calls" ADD COLUMN "allow_edits" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_resume_tokens" ADD COLUMN "purpose" text DEFAULT 'resume' NOT NULL;