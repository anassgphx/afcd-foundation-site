-- Manual rollback of 0056_community (not run automatically). Run with Studio stopped and the code of the release before
-- AFCD Community. Every account, discussion and reply is lost: export the tables first if they are needed. The community
-- pages (community*.html) must be removed from the website by hand (src/pages, the site root, then rebuild).
BEGIN;
DELETE FROM "form_settings" WHERE "key" IN ('community', 'community_accounts');
DROP TABLE IF EXISTS "community_reports", "community_votes", "community_sessions", "community_codes", "community_posts", "community_members";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798297282491;
COMMIT;
