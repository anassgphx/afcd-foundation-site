CREATE TABLE "apply_followups" (
	"draft_id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"queued_by" uuid,
	"queued_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"tried_at" timestamp with time zone,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "apply_followups" ADD CONSTRAINT "apply_followups_draft_id_apply_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."apply_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_followups" ADD CONSTRAINT "apply_followups_queued_by_users_id_fk" FOREIGN KEY ("queued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apply_followups_status_idx" ON "apply_followups" USING btree ("status");