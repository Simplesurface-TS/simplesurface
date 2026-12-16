-- Migration 0108: moe_runs fork lineage — forked_from_run_id + forked_at_sequence.
--
-- There is no sessions table: `moe_runs` IS the conversation. "Branch a chat"
-- and "switch assistants mid-conversation" both reduce to ONE operation —
-- forkRun(parentRunId, atSequenceNum, { agentId?, modelId? }): a new run
-- carrying a copy of the transcript (moe_messages) + its provenance
-- (moe_sources / moe_citations) up to `atSequenceNum`. See lib/fork-run.ts.
--
-- Two columns record the lineage:
--
--   * `forked_from_run_id` — the parent run this one was forked from. A
--     non-null value marks a "side thread" that renders nested under its
--     parent in the sessions panel (never a top-level row). Cleared when a
--     fork is promoted to the main thread ("Make this the main thread" —
--     a pointer flip: the promoted run's pointer is cleared and the former
--     parent gains one pointing at the promoted run).
--
--   * `forked_at_sequence` — the parent `moe_messages.sequence_num` the fork
--     was taken at. Drives the "Side thread from turn N" breadcrumb and the
--     nested-list ordering.
--
-- FK-less BY DESIGN, matching `agent_id` (0058) / `model_id` (0074) /
-- `template_source_run_id`: deleting or erasing a parent run must NOT cascade
-- away a forked child conversation. A dangling `forked_from_run_id` simply
-- means the fork's parent is gone — the fork stays a readable top-level-ish
-- conversation (the sessions panel treats an unresolvable parent as a root).
--
-- Partial index on `forked_from_run_id` sized to the sessions-panel nested
-- lookup ("every side thread of the runs on this page") — the common row has
-- a NULL here, so the index stays small.
--
-- Additive + nullable, so existing rows need no backfill (they're all main
-- threads). No RLS change — moe_runs already FORCEs the workspace-member
-- policy and both new columns inherit it. Idempotent: ADD COLUMN IF NOT
-- EXISTS + CREATE INDEX IF NOT EXISTS.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS forked_from_run_id uuid;

--> statement-breakpoint

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS forked_at_sequence integer;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_runs_forked_from_run_idx
  ON moe_runs (forked_from_run_id)
  WHERE forked_from_run_id IS NOT NULL;
