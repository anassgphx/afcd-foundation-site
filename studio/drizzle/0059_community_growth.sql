CREATE TABLE "community_follows" (
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"due_at" timestamp with time zone,
	"mailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_follows_member_id_kind_target_pk" PRIMARY KEY("member_id","kind","target")
);
--> statement-breakpoint
CREATE TABLE "community_spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"intro" text DEFAULT '' NOT NULL,
	"link" text DEFAULT '' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_spaces_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "community_topics" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"label_fr" text DEFAULT '' NOT NULL,
	"label_ar" text DEFAULT '' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "community_members" ADD COLUMN "weekly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_members" ADD COLUMN "weekly_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_members" ADD COLUMN "trusted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "space_id" uuid;--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "check_after" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "search" text;--> statement-breakpoint
ALTER TABLE "community_follows" ADD CONSTRAINT "community_follows_member_id_community_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."community_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_follows_target_idx" ON "community_follows" USING btree ("kind","target");--> statement-breakpoint
CREATE INDEX "community_follows_due_idx" ON "community_follows" USING btree ("due_at");--> statement-breakpoint
ALTER TABLE "community_posts" ADD CONSTRAINT "community_posts_space_id_community_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."community_spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_posts_space_idx" ON "community_posts" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "community_posts_search_idx" ON "community_posts" USING gin (array_to_tsvector(string_to_array("search", ' ')));--> statement-breakpoint
INSERT INTO "community_topics" ("key", "label", "label_fr", "label_ar", "sort") VALUES
	('programmes', 'Programmes', 'Programmes', 'البرامج', 1),
	('volunteering', 'Volunteering', 'Bénévolat', 'التطوع', 2),
	('ideas', 'Ideas', 'Idées', 'أفكار', 3),
	('civic', 'Civil society', 'Société civile', 'المجتمع المدني', 4),
	('general', 'General', 'Général', 'عام', 5)
ON CONFLICT DO NOTHING;
