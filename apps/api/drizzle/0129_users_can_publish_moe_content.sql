-- Migration 0129: who may publish Moe content (A3, 28 Oct; approved by the lead for Joshua).
--
-- Anyone with Bench access can draft, test and run evals. Only a person with this permission can publish a content
-- version or roll one back (routes/admin/moe-content.ts, checked by assertCanPublishMoeContent in
-- moe-content/service.ts). Set on the admin person page next to Make/Remove admin.
--
-- Backfill: every live platform admin keeps publishing (Joshua included). Erasure resets it with the rest of the
-- tombstone (lib/erase-user.ts). Idempotent.

ALTER TABLE users ADD COLUMN IF NOT EXISTS can_publish_moe_content BOOLEAN NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE users SET can_publish_moe_content = true
WHERE (is_admin = true OR role = 'admin') AND deleted_at IS NULL;
