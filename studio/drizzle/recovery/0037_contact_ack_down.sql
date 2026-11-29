-- Manual rollback of 0037_contact_ack (not run automatically). Run with Studio stopped, together with reverting the code.
-- Back up first (pg_dump). Removes the contact-form confirmation outbox (who was sent a confirmation and when). The
-- messages themselves and their Inbox history (ack_sent / ack_skipped / ack_failed events) are kept; the old code shows
-- those events as plain lines. The confirmation texts in seo_settings 'settings:contact-ack' are removed too.
BEGIN;
DROP TABLE IF EXISTS "form_ack_messages";
DELETE FROM "seo_settings" WHERE "key" = 'settings:contact-ack';
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795948304836;
COMMIT;
