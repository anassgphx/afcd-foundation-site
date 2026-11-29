-- Manual rollback of 0039_apply_receipts_default_on (not run automatically). Run with Studio stopped, together with
-- reverting the code. Back up first (pg_dump). Switches receipts back off only for the calls the migration switched on
-- and puts the old default back; receipts already sent stay sent.
BEGIN;
UPDATE "apply_calls" SET "receipt_enabled" = false
WHERE "id"::text IN (SELECT jsonb_array_elements_text("meta"->'calls') FROM "audit_log" WHERE "action" = 'apply.receipts.default_on')
  AND "id"::text NOT IN (SELECT "entity_id" FROM "audit_log" WHERE "action" = 'apply.receipts' AND "entity_id" IS NOT NULL
    AND "created_at" > (SELECT max("created_at") FROM "audit_log" WHERE "action" = 'apply.receipts.default_on'));
ALTER TABLE "apply_calls" ALTER COLUMN "receipt_enabled" SET DEFAULT false;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795970294686;
COMMIT;
