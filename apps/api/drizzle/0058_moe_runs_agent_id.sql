-- Migration 0058: moe_runs.agent_id — the agent a conversation runs as.
--
-- NULL = the default Moe persona (personas/moe-analyst.md); a uuid = a
-- user-authored `agents` row (migration 0057). The chat orchestrator reads
-- this on every turn: a set agent_id loads that agent's instructions + tool
-- allow-list in place of Moe's. Switching agents starts a NEW conversation,
-- so a row's agent_id is fixed for the life of the conversation.
--
-- FK-less by design (like moe_sources.session_id and other soft cross-table
-- refs): a deleted/soft-deleted agent must NOT cascade into conversation
-- history. The orchestrator null-resolves a missing or disabled agent and
-- gracefully falls back to the default Moe persona, so a dangling agent_id
-- degrades the conversation to Moe rather than 500-ing or losing history.
--
-- Additive + nullable, so existing rows need no backfill (they're all Moe).
-- Idempotent: ADD COLUMN IF NOT EXISTS.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS agent_id uuid;
