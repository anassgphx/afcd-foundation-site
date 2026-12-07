-- Manual rollback of 0049_apply_announce (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Removes each call's "Announce with a popup" setting; nothing else changes.
BEGIN;
ALTER TABLE "apply_calls" DROP COLUMN "announce";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796652046289;
COMMIT;
