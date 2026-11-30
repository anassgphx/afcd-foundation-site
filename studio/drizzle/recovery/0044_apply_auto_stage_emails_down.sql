-- Manual rollback of 0044_apply_auto_stage_emails (not run automatically). Run with Studio stopped, together with
-- reverting the code. Back up first (pg_dump). Calls stop sending stage emails automatically; emails already sent stay.
BEGIN;
ALTER TABLE "apply_calls" DROP COLUMN "auto_stage_emails";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796071547379;
COMMIT;
