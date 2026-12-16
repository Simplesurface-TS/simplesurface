-- Migration 0127: the turn that owns a chat's run row (review of PR #915, finding 1).
--
-- moe_runs.id is the chat's stable id, so a stopped turn and the turn sent right after it share the row. Each turn
-- writes its own round id (the id on every SSE frame it sends) here when it flips the row to running. The cancel
-- route, the producer's cancel poll and every finalize act only while the row's round_id is their own, so a stopped
-- turn's late finalize can never close or abort the turn that followed it.
--
-- NULL on rows written before this migration; every turn started after it sets one. Idempotent.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS round_id UUID;
