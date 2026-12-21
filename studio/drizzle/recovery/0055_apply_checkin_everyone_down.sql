-- Manual rollback of 0055_apply_checkin_everyone (not run automatically). Run with Studio stopped and the code of the
-- release before it deployed. Back up first (pg_dump). Check-in rows of team members without an email are deleted (they
-- cannot exist under the old index); nobody else is touched.
BEGIN;
DELETE FROM "apply_attendees" WHERE "email" = '';
DROP INDEX "apply_attendees_email_uq";
CREATE UNIQUE INDEX "apply_attendees_email_uq" ON "apply_attendees" USING btree ("call_id","email");
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1797869924490;
COMMIT;
