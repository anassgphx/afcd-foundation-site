-- Manual rollback of 0040_apply_responses_views (not run automatically). Run with Studio stopped, together with reverting
-- the code. Back up first (pg_dump). Forgets the saved views of the responses table; no application data is touched.
BEGIN;
DROP INDEX IF EXISTS "apply_submissions_answers_gin";
DROP TABLE IF EXISTS "apply_saved_views";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796040861834;
COMMIT;
