CREATE TABLE "form_ack_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid,
	"to_email" text NOT NULL,
	"lang" text DEFAULT 'en' NOT NULL,
	"ip_hash" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"provider_message_id" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "form_ack_messages" ADD CONSTRAINT "form_ack_messages_submission_id_form_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."form_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_ack_messages_queue_idx" ON "form_ack_messages" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "form_ack_messages_to_idx" ON "form_ack_messages" USING btree ("to_email","created_at");--> statement-breakpoint
CREATE INDEX "form_ack_messages_ip_idx" ON "form_ack_messages" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "form_ack_messages_sub_idx" ON "form_ack_messages" USING btree ("submission_id");