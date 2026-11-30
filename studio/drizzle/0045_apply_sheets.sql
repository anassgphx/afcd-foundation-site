CREATE TABLE "apply_sheets" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"spreadsheet_id" text NOT NULL,
	"url" text NOT NULL,
	"status" text DEFAULT 'linked' NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	"data_hash" text,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"linked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apply_sheets" ADD CONSTRAINT "apply_sheets_call_id_apply_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."apply_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apply_sheets" ADD CONSTRAINT "apply_sheets_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;