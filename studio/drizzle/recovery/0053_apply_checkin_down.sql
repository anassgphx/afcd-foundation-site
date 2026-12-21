-- Manual rollback of 0053_apply_checkin (not run automatically). Run with Studio stopped, together with reverting the
-- code. Back up first (pg_dump). Removes the event check-in: event details, guests, who confirmed and who arrived.
-- No application, call or email template changes (saved check-in email texts stay as unused rows).
BEGIN;
DROP TABLE "apply_attendees";
DROP TABLE "apply_events";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1797851129852;
COMMIT;
