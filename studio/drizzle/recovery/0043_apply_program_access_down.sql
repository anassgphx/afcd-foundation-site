-- Manual rollback of 0043_apply_program_access (not run automatically). Run with Studio stopped, together with
-- reverting the code. Back up first (pg_dump). Users limited to some programs see every call again.
BEGIN;
DROP TABLE "apply_access";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796049954438;
COMMIT;
