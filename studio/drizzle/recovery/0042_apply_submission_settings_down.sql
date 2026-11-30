-- Manual rollback of 0042_apply_submission_settings (not run automatically). Run with Studio stopped, together with
-- reverting the code. Back up first (pg_dump). Calls lose their application cap, one-per-email and edit settings;
-- links to change an application stop working.
-- Applications being changed (drafts in "editing") go back to "submitted": the application itself is unchanged.
BEGIN;
UPDATE "apply_drafts" SET "status" = 'submitted' WHERE "status" = 'editing';
ALTER TABLE "apply_calls" DROP COLUMN "max_applications";
ALTER TABLE "apply_calls" DROP COLUMN "one_per_email";
ALTER TABLE "apply_calls" DROP COLUMN "allow_edits";
ALTER TABLE "apply_resume_tokens" DROP COLUMN "purpose";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796048528781;
COMMIT;
