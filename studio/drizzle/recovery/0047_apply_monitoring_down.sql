-- Manual rollback of 0047_apply_monitoring (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Removes each call's intake target and alert settings; nothing else changes.
BEGIN;
ALTER TABLE "apply_calls" DROP COLUMN "monitoring";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796118542303;
COMMIT;
