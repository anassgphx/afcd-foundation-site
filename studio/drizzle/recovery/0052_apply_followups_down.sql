-- Manual rollback of 0052_apply_followups (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Forgets who already got a follow-up email; no application or draft changes.
BEGIN;
DROP TABLE "apply_followups";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1797434217696;
COMMIT;
