-- Manual rollback of 0045_apply_sheets (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Calls are no longer linked to Google Sheets; the sheets stay in Google Drive.
BEGIN;
DROP TABLE "apply_sheets";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796071975724;
COMMIT;
