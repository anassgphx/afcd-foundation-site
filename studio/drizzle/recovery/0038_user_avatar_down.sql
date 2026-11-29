-- Manual rollback of 0038_user_avatar (not run automatically). Run with Studio stopped, together with reverting the code.
-- Back up first (pg_dump). Forgets which photo each user has; the files in <data>/avatars stay and can be deleted by hand.
BEGIN;
ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_crop";
ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_key";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795963095816;
COMMIT;
