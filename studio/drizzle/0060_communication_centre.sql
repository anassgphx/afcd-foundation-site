CREATE TABLE "apply_mail_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"reply_id" uuid,
	"message_id" uuid,
	"name" text NOT NULL,
	"storage_key" text NOT NULL,
	"kind" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" integer NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_mail_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"variants" jsonb NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp with time zone,
	"rev" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_mail_settings" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"from_hour" integer DEFAULT 9 NOT NULL,
	"to_hour" integer DEFAULT 19 NOT NULL,
	"weekends" boolean DEFAULT true NOT NULL,
	"daily_max" integer DEFAULT 100 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"call_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"member_key" text DEFAULT '' NOT NULL,
	"mail_id" text NOT NULL,
	"refs" text DEFAULT '' NOT NULL,
	"from_name" text DEFAULT '' NOT NULL,
	"from_email" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"quoted" text DEFAULT '' NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"unverified" boolean DEFAULT false NOT NULL,
	"left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_saved_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid,
	"title" text NOT NULL,
	"texts" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apply_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"member_key" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"owner_id" uuid,
	"last_in_at" timestamp with time zone,
	"waiting_since" timestamp with time zone,
	"unread" boolean DEFAULT true NOT NULL,
	"snooze_until" timestamp with time zone,
	"alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apply_message_batches" ADD COLUMN "audience" text;--> statement-breakpoint
ALTER TABLE "apply_message_batches" ADD COLUMN "question" text;--> statement-breakpoint
ALTER TABLE "apply_message_batches" ADD COLUMN "send_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "audience" text;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "question" text;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "root_id" uuid;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "answer_by" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "answer" text;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "answer_via" text;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "reply_to_id" uuid;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD COLUMN "bounced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "apply_mail_files" ADD CONSTRAINT "apply_mail_files_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_files" ADD CONSTRAINT "apply_mail_files_submission_id_apply_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."apply_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_files" ADD CONSTRAINT "apply_mail_files_reply_id_apply_replies_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."apply_replies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_files" ADD CONSTRAINT "apply_mail_files_message_id_apply_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."apply_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_files" ADD CONSTRAINT "apply_mail_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_rules" ADD CONSTRAINT "apply_mail_rules_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_rules" ADD CONSTRAINT "apply_mail_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_mail_settings" ADD CONSTRAINT "apply_mail_settings_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_replies" ADD CONSTRAINT "apply_replies_thread_id_apply_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."apply_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_replies" ADD CONSTRAINT "apply_replies_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_replies" ADD CONSTRAINT "apply_replies_submission_id_apply_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."apply_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_saved_replies" ADD CONSTRAINT "apply_saved_replies_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_saved_replies" ADD CONSTRAINT "apply_saved_replies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_threads" ADD CONSTRAINT "apply_threads_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_threads" ADD CONSTRAINT "apply_threads_submission_id_apply_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."apply_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_threads" ADD CONSTRAINT "apply_threads_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "apply_mail_files_storage_uq" ON "apply_mail_files" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "apply_mail_files_sub_idx" ON "apply_mail_files" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "apply_mail_files_reply_idx" ON "apply_mail_files" USING btree ("reply_id");--> statement-breakpoint
CREATE INDEX "apply_mail_files_message_idx" ON "apply_mail_files" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "apply_mail_rules_call_idx" ON "apply_mail_rules" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_replies_mail_uq" ON "apply_replies" USING btree ("mail_id");--> statement-breakpoint
CREATE INDEX "apply_replies_thread_idx" ON "apply_replies" USING btree ("thread_id","received_at");--> statement-breakpoint
CREATE INDEX "apply_replies_sub_idx" ON "apply_replies" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "apply_saved_replies_call_idx" ON "apply_saved_replies" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "apply_threads_person_uq" ON "apply_threads" USING btree ("submission_id","member_key");--> statement-breakpoint
CREATE INDEX "apply_threads_call_idx" ON "apply_threads" USING btree ("call_id","state");--> statement-breakpoint
ALTER TABLE "apply_messages" ADD CONSTRAINT "apply_messages_rule_id_apply_mail_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."apply_mail_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_messages" ADD CONSTRAINT "apply_messages_reply_to_id_apply_replies_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."apply_replies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apply_messages_provider_idx" ON "apply_messages" USING btree ("provider_message_id");