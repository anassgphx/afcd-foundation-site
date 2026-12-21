DROP INDEX "apply_attendees_submission_uq";--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD COLUMN "member_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "member_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_submissions" ADD COLUMN "team" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "apply_submissions" ADD COLUMN "team_edited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "apply_attendees_person_uq" ON "apply_attendees" USING btree ("submission_id","member_key");