-- Manual rollback of 0048_apply_retention (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Removes each call's retention period, postponement and flags; no application changes.
BEGIN;
ALTER TABLE "apply_calls" DROP COLUMN "retention";
ALTER TABLE "apply_calls" DROP COLUMN "retention_months";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796123539678;
COMMIT;
