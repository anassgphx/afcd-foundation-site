-- Manual rollback of 0054_apply_teams (not run automatically). Run with Studio stopped and the code of the release before
-- it deployed. Back up first (pg_dump). Team members' check-in rows and queued emails to team members are deleted; the
-- applications themselves are not touched apart from losing their team list.
BEGIN;
DELETE FROM "apply_attendees" WHERE "member_key" <> '';
DROP INDEX "apply_attendees_person_uq";
ALTER TABLE "apply_attendees" DROP COLUMN "member_key";
CREATE UNIQUE INDEX "apply_attendees_submission_uq" ON "apply_attendees" USING btree ("submission_id");
DELETE FROM "apply_messages" WHERE "member_key" <> '';
ALTER TABLE "apply_messages" DROP COLUMN "member_key";
ALTER TABLE "apply_submissions" DROP COLUMN "team_edited";
ALTER TABLE "apply_submissions" DROP COLUMN "team";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1797859610172;
COMMIT;
