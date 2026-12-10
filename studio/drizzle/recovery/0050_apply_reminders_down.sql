-- Manual rollback of 0050_apply_reminders (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Forgets the deadline reminders applicants asked for; no application changes.
BEGIN;
DROP TABLE "apply_reminders";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796925770457;
COMMIT;
