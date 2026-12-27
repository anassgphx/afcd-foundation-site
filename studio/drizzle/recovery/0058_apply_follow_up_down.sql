-- Manual rollback of 0058_apply_follow_up (not run automatically). Run with Studio stopped and the code of the release
-- before it deployed. Back up first (pg_dump): every follow-up form, group and answer is deleted. Applications,
-- decisions and the check-in list are not touched.
BEGIN;
ALTER TABLE "apply_attendees" DROP COLUMN "group_id";
DROP TABLE "apply_participant_answers";
DROP TABLE "apply_participant_forms";
DROP TABLE "apply_groups";
DROP TABLE "apply_journeys";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1798298838320;
COMMIT;
