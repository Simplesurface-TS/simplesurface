-- Migration 0075: moe_models.user_visible — gate which models END USERS see
-- in the chat model selector (PR-5).
--
-- `enabled` gates whether a model runs at all; `user_visible` additionally
-- gates whether a non-admin can PICK it. The user-facing GET /api/models
-- filters on `enabled AND user_visible` (and a present chat client); the
-- admin Models page edits this flag. Default false so a newly-seeded model
-- is never silently exposed to users.
--
-- Backfill: expose the two Anthropic models at launch so the selector ships
-- non-empty without a manual admin step. Keyed by canonical model_id; a
-- no-op where the row is absent. Anthropic only — OpenAI is failover-only
-- (lossy history + image-drop), so it stays admin-invisible by default.

ALTER TABLE moe_models ADD COLUMN IF NOT EXISTS user_visible boolean NOT NULL DEFAULT false;

UPDATE moe_models
SET user_visible = true
WHERE model_id IN ('claude-sonnet-4-6', 'claude-haiku-4-5');
