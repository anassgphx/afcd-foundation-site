CREATE TABLE "apply_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_journeys" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"start_date" text,
	"end_date" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_participant_answers" (
	"form_id" uuid NOT NULL,
	"attendee_id" uuid NOT NULL,
	"mail" text,
	"mail_attempts" integer DEFAULT 0 NOT NULL,
	"mail_tried_at" timestamp with time zone,
	"mail_failed" boolean DEFAULT false NOT NULL,
	"invited_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"answers" jsonb,
	"answered_at" timestamp with time zone,
	"via" text,
	CONSTRAINT "apply_participant_answers_form_id_attendee_id_pk" PRIMARY KEY("form_id","attendee_id")
);
--> statement-breakpoint
CREATE TABLE "apply_participant_forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" jsonb NOT NULL,
	"intro" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"groups" jsonb,
	"questions" jsonb NOT NULL,
	"pair_id" uuid,
	"timing" jsonb NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"hide_names" boolean DEFAULT false NOT NULL,
	"qr_open" boolean DEFAULT false NOT NULL,
	"open_key" text NOT NULL,
	"email" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "apply_groups" ADD CONSTRAINT "apply_groups_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_journeys" ADD CONSTRAINT "apply_journeys_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_participant_answers" ADD CONSTRAINT "apply_participant_answers_form_id_apply_participant_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."apply_participant_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_participant_answers" ADD CONSTRAINT "apply_participant_answers_attendee_id_apply_attendees_id_fk" FOREIGN KEY ("attendee_id") REFERENCES "public"."apply_attendees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_participant_forms" ADD CONSTRAINT "apply_participant_forms_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_participant_forms" ADD CONSTRAINT "apply_participant_forms_pair_id_apply_participant_forms_id_fk" FOREIGN KEY ("pair_id") REFERENCES "public"."apply_participant_forms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_participant_forms" ADD CONSTRAINT "apply_participant_forms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apply_groups_call_idx" ON "apply_groups" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "apply_participant_answers_mail_idx" ON "apply_participant_answers" USING btree ("mail");--> statement-breakpoint
CREATE INDEX "apply_participant_answers_person_idx" ON "apply_participant_answers" USING btree ("attendee_id");--> statement-breakpoint
CREATE INDEX "apply_participant_forms_call_idx" ON "apply_participant_forms" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_participant_forms_key_uq" ON "apply_participant_forms" USING btree ("open_key");--> statement-breakpoint
ALTER TABLE "apply_attendees" ADD CONSTRAINT "apply_attendees_group_id_apply_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."apply_groups"("id") ON DELETE set null ON UPDATE no action;