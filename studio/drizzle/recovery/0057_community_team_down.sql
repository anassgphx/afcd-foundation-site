-- Manual rollback of 0057_community_team (not run automatically). Run with Studio stopped and the code of the release
-- before it deployed. Saved replies and who looks after which community post are lost; posts are not touched.
BEGIN;
ALTER TABLE "community_posts" DROP COLUMN IF EXISTS "assigned_to";
DROP TABLE IF EXISTS "community_saved_replies";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798298405396;
COMMIT;
