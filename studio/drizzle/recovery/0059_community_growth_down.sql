-- Manual rollback of 0059_community_growth (not run automatically). Run with Studio stopped and the code of the release
-- before it deployed. Topics and spaces the team made, who follows what, weekly summaries and trusted people are lost;
-- posts are not touched (one with a topic the team added shows under "General").
BEGIN;
DROP INDEX IF EXISTS "community_posts_search_idx";
DROP INDEX IF EXISTS "community_posts_space_idx";
ALTER TABLE "community_posts" DROP COLUMN IF EXISTS "search", DROP COLUMN IF EXISTS "check_after", DROP COLUMN IF EXISTS "space_id";
ALTER TABLE "community_members" DROP COLUMN IF EXISTS "trusted_at", DROP COLUMN IF EXISTS "weekly_at", DROP COLUMN IF EXISTS "weekly";
DROP TABLE IF EXISTS "community_follows";
DROP TABLE IF EXISTS "community_spaces";
DROP TABLE IF EXISTS "community_topics";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798458022913;
COMMIT;
