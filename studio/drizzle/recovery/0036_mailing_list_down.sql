-- Manual rollback of 0036_mailing_list (not run automatically). Run with Studio stopped, together with reverting the code.
-- Back up first (pg_dump). Campaigns and their per-recipient delivery records are removed. Subscribers are kept; people
-- who never confirmed (status 'unconfirmed') and bounced addresses are set to 'unsubscribed' so the old code, which
-- only knows subscribed/unsubscribed, never mails them.
BEGIN;
DROP TABLE IF EXISTS "newsletter_messages";
DROP TABLE IF EXISTS "newsletter_campaigns";
UPDATE "newsletter_subscribers" SET "status" = 'unsubscribed', "unsubscribed_at" = COALESCE("unsubscribed_at", now()) WHERE "status" IN ('unconfirmed', 'bounced');
DROP INDEX IF EXISTS "newsletter_token_uq";
DROP INDEX IF EXISTS "newsletter_status_idx";
ALTER TABLE "newsletter_subscribers" DROP CONSTRAINT IF EXISTS "newsletter_subscribers_added_by_users_id_fk";
ALTER TABLE "newsletter_subscribers" DROP COLUMN IF EXISTS "name", DROP COLUMN IF EXISTS "lang", DROP COLUMN IF EXISTS "tags",
  DROP COLUMN IF EXISTS "consent", DROP COLUMN IF EXISTS "confirmed_at", DROP COLUMN IF EXISTS "confirm_token_hash",
  DROP COLUMN IF EXISTS "confirm_sent_at", DROP COLUMN IF EXISTS "confirm_sends", DROP COLUMN IF EXISTS "token",
  DROP COLUMN IF EXISTS "unsubscribe_reason", DROP COLUMN IF EXISTS "bounced_at", DROP COLUMN IF EXISTS "last_error", DROP COLUMN IF EXISTS "added_by";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795946911086;
COMMIT;
