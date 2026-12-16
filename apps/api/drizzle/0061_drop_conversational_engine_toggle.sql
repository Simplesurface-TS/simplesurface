-- ────────────────────────────────────────────────────────────────
-- 0061_drop_conversational_engine_toggle
-- ────────────────────────────────────────────────────────────────
--
-- Remove the dead `conversationalEngine` toggle. The "experts" engine was
-- retired and its tables dropped in 0059_drop_experts; the live chat path
-- never read this toggle. workspace_moe_engine exists solely for the
-- per-workspace override → drop the whole table (DROP TABLE CASCADE also
-- removes its CHECK constraint, member-read RLS policy, and the
-- blitz_api_app SELECT grant). moe_admin_config also holds the LIVE
-- default_message + default_model_id fields, so drop ONLY the dead column.
-- ────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS workspace_moe_engine CASCADE;

--> statement-breakpoint

ALTER TABLE moe_admin_config DROP COLUMN IF EXISTS conversational_engine;
