CREATE TABLE "apply_reminders" (
	"draft_id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"tried_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "apply_reminders" ADD CONSTRAINT "apply_reminders_draft_id_apply_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."apply_drafts"("id") ON DELETE cascade ON UPDATE no action;