-- Manual rollback of 0060_communication_centre (not run automatically). Run with Studio stopped and the code of the
-- release before it deployed. Conversations, emails people sent back, automatic rules and ready replies are lost; the
-- emails Studio sent stay. Files that came with emails remain in <data>/apply-files under names nothing points at.
-- Emails still waiting to go out that only this version understands are cancelled first.
BEGIN;
UPDATE "apply_messages" SET "status" = 'cancelled', "last_error" = 'Not sent: the communication centre was removed.' WHERE "status" IN ('queued', 'sending') AND ("kind" IN ('reply', 'rule') OR "question" IS NOT NULL);
ALTER TABLE "apply_messages" DROP COLUMN IF EXISTS "audience", DROP COLUMN IF EXISTS "question", DROP COLUMN IF EXISTS "root_id", DROP COLUMN IF EXISTS "answer_by",
  DROP COLUMN IF EXISTS "answer", DROP COLUMN IF EXISTS "answered_at", DROP COLUMN IF EXISTS "answer_via", DROP COLUMN IF EXISTS "rule_id", DROP COLUMN IF EXISTS "reply_to_id", DROP COLUMN IF EXISTS "bounced_at";
DROP INDEX IF EXISTS "apply_messages_provider_idx";
ALTER TABLE "apply_message_batches" DROP COLUMN IF EXISTS "audience", DROP COLUMN IF EXISTS "question", DROP COLUMN IF EXISTS "send_at";
DROP TABLE IF EXISTS "apply_mail_files";
DROP TABLE IF EXISTS "apply_replies";
DROP TABLE IF EXISTS "apply_threads";
DROP TABLE IF EXISTS "apply_mail_rules";
DROP TABLE IF EXISTS "apply_mail_settings";
DROP TABLE IF EXISTS "apply_saved_replies";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798496210840;
COMMIT;
