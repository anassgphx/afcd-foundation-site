-- Manual rollback of 0041_apply_viewer_role (not run automatically). Run with Studio stopped, together with reverting
-- the code. Back up first (pg_dump). Applications Viewers become Read-Only users (their accounts are kept).
BEGIN;
-- Postgres cannot drop enum values: rebuild "role" without application_viewer
UPDATE "users" SET "role" = 'read_only' WHERE "role"::text = 'application_viewer';
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TYPE "role" RENAME TO "role_before_0041_down";
CREATE TYPE "role" AS ENUM('super_admin', 'website_admin', 'content_editor', 'content_reviewer', 'media_manager', 'seo_manager', 'read_only', 'application_manager', 'application_reviewer');
ALTER TABLE "users" ALTER COLUMN "role" TYPE "role" USING "role"::text::"role";
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'read_only';
DROP TYPE "role_before_0041_down";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796044664411;
COMMIT;
