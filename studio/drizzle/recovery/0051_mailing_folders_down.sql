-- Manual rollback of 0051_mailing_folders (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Forgets newsletter folders, people lists (not the people), click totals and the
-- welcome email. Links in newsletters already delivered stop working.
BEGIN;
DELETE FROM "newsletter_messages" WHERE "kind" = 'welcome';
DELETE FROM "newsletter_campaigns" WHERE "kind" = 'welcome';
DROP INDEX "newsletter_campaigns_welcome_uq";
ALTER TABLE "newsletter_campaigns" DROP COLUMN "folder_id";
ALTER TABLE "newsletter_campaigns" DROP COLUMN "kind";
DROP TABLE "newsletter_links";
DROP TABLE "newsletter_list_members";
DROP TABLE "newsletter_lists";
DROP TABLE "newsletter_folders";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796927757987;
COMMIT;
