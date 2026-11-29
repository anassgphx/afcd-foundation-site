ALTER TABLE "apply_calls" ALTER COLUMN "receipt_enabled" SET DEFAULT true;--> statement-breakpoint
-- Calls not yet closed get the "Application received" email, unless someone already chose a setting for that call
-- (an apply.receipts entry in the audit log). Closed, under evaluation, completed and archived calls are left alone.
-- Nothing is sent here: a receipt is only queued when an application is submitted. The calls switched on are listed
-- in one audit entry (apply.receipts.default_on) so the rollback can switch exactly those back off.
WITH switched AS (
  UPDATE "apply_calls" SET "receipt_enabled" = true
  WHERE "receipt_enabled" = false
    AND "status" IN ('draft', 'in_review', 'changes_requested', 'approved', 'scheduled', 'open', 'paused')
    AND "id"::text NOT IN (SELECT "entity_id" FROM "audit_log" WHERE "action" = 'apply.receipts' AND "entity_id" IS NOT NULL)
  RETURNING "id", "reference"
)
INSERT INTO "audit_log" ("action", "entity_type", "summary", "meta")
SELECT 'apply.receipts.default_on', 'apply_call', 'Receipt emails switched on for ' || string_agg("reference", ', ' ORDER BY "reference"), jsonb_build_object('calls', jsonb_agg("id"))
FROM switched HAVING count(*) > 0;
