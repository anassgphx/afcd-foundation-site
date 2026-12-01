-- Manual rollback of 0046_apply_alumni (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Only an index is removed: no data changes. Mailing-list consents recorded as
-- "application" stay valid records of what each person agreed to.
BEGIN;
DROP INDEX IF EXISTS "apply_submissions_email_idx";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796116258959;
COMMIT;
