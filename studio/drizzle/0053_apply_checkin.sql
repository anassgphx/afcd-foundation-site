CREATE TABLE "apply_attendees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"submission_id" uuid,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"organization" text DEFAULT '' NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"approval" text DEFAULT 'approved' NOT NULL,
	"token" text NOT NULL,
	"rsvp" text DEFAULT 'pending' NOT NULL,
	"rsvp_at" timestamp with time zone,
	"arrival" text DEFAULT '' NOT NULL,
	"mail" text,
	"mail_attempts" integer DEFAULT 0 NOT NULL,
	"mail_tried_at" timestamp with time zone,
	"mail_failed" boolean DEFAULT false NOT NULL,
	"invited_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"checked_in_at" timestamp with time zone,
	"checked_in_by" uuid,
	"check_in_via" text,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_events" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"date" text NOT NULL,
	"time" text NOT NULL,
	"venue" text DEFAULT '' NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"map_url" text DEFAULT '' NOT NULL,
	"auto_send" boolean DEFAULT true NOT NULL,
	"guests_open" boolean DEFAULT false NOT NULL,
	"guests_approve" boolean DEFAULT true NOT NULL,
	"guests_limit" integer,
	"guest_key" text NOT NULL,
	"self_check_in" boolean DEFAULT false NOT NULL,
	"venue_key" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD CONSTRAINT "apply_attendees_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD CONSTRAINT "apply_attendees_submission_id_apply_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."apply_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD CONSTRAINT "apply_attendees_checked_in_by_users_id_fk" FOREIGN KEY ("checked_in_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD CONSTRAINT "apply_attendees_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_events" ADD CONSTRAINT "apply_events_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_events" ADD CONSTRAINT "apply_events_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "apply_attendees_token_uq" ON "apply_attendees" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_attendees_email_uq" ON "apply_attendees" USING btree ("call_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_attendees_submission_uq" ON "apply_attendees" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "apply_attendees_mail_idx" ON "apply_attendees" USING btree ("mail");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_events_guest_key_uq" ON "apply_events" USING btree ("guest_key");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_events_venue_key_uq" ON "apply_events" USING btree ("venue_key");