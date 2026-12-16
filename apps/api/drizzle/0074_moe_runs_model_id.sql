-- Migration 0074: moe_runs.model_id — per-conversation model lock (PR-5).
--
-- The canonical MODEL_REGISTRY id (e.g. "claude-sonnet-4-6") this
-- conversation runs on. NULL = the platform default (the orchestrator's
-- hardcoded Anthropic default model). Resolved to a provider +
-- providerModelId at run time (providers/provider-for-model.ts).
--
-- Like `agent_id` (migration 0058) it is FK-less and fixed for the life of
-- the conversation: switching the model starts a NEW run. The per-chat lock
-- sidesteps the cross-provider conversation-history incompatibility
-- (Anthropic tool_use/tool_result vs OpenAI tool_calls) and keeps prompt
-- caching valid. On a continuation the persisted value wins over whatever
-- the request carried.
--
-- Nullable, no RLS change — moe_runs already FORCEs the workspace-member
-- policy and the new column inherits it.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS model_id text;
