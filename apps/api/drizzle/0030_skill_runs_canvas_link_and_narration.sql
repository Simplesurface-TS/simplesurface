-- Migration 0030: skill_runs canvas link + narration log.
--
-- Sprint 18.1 — trust contract (A1 + A4). Fixes the user-caught
-- "IN/Global mismatch" bug: re-running a Research prompt completes
-- successfully (narration says "Globally", cost reflects new run),
-- but the canvas Result block keeps showing the old (IN) data.
--
-- Root cause: result block IDs are derived from the prompt block ID
-- (`result:<promptBlockId>`), so re-running spawns blocks with
-- IDs that collide with existing blocks. addBlock no-ops on a
-- duplicate ID, leaving the stale result attached. Worse: nothing
-- on the server links a `skill_runs` row back to its canvas block,
-- so server-side reconciliation is impossible.
--
-- Two new columns address both:
--
--   * canvas_block_id text — the canvas block ID (UUID) of the
--     result block this run produced. Set by the web client after
--     spawn via PATCH /skill-runs/:id/canvas-block-id. Enables
--     server-side audit (which result block was rendered for
--     which run) and is the durable backbone for the atomic-swap
--     mechanic on re-run (A3).
--
--   * narration_log jsonb — append-only log of the SSE events the
--     skill orchestrator emitted during this run (skill:started,
--     skill:progress chunks, skill:completed). Today narration
--     lives in transient React state in the chat surface; after
--     reload the analyst has no log of what Moe said while
--     producing the artifact. Persisting here gives prompt blocks
--     a "View narration" affordance that survives reload (A4).
--
-- Why JSONB array, not separate `skill_run_events` table:
--   - Read pattern is "the narration log for this single run."
--     A normalized table would mean a JOIN on every render.
--   - Append-only inside a single run; no fanout reads across
--     workspaces.
--   - Sprint 17 eval harness queries skill_runs WHERE conditions
--     stay simple (no extra JOIN).
--   - Should narration become high-cardinality enough to warrant
--     a separate table (1000s of progress chunks per run), the
--     migration is straightforward and isolated.
--
-- Why nullable canvas_block_id (no default):
--   - Existing skill_runs rows pre-date this column; backfilling
--     to a deterministic value would require deriving it from the
--     OLD `result:<id>` ID format, which itself is the bug we're
--     fixing. Leaving NULL means "this run pre-dates the canvas-
--     link contract" — explicit + queryable.
--   - Re-runs that spawn fresh result blocks populate it
--     immediately via the PATCH endpoint; no backfill cycle.
--
-- Why narration_log NOT NULL DEFAULT '[]'::jsonb:
--   - Empty array is the correct "no narration yet" state during
--     skill:started → skill:completed window.
--   - NULL would force every consumer to coalesce; the default
--     makes append (jsonb_set / `||` operator) trivially idempotent.
--
-- Idempotency: ADD COLUMN IF NOT EXISTS + CREATE INDEX IF NOT
-- EXISTS. Re-running on a caught-up DB is a no-op.
--
-- RLS posture:
--   - skill_runs already has RLS forced (migration 0024). The new
--     columns inherit the workspace_id-scoped policy automatically
--     — only workspace members can read/write narration or set the
--     canvas_block_id. The PATCH endpoint runs inside withRLS and
--     adds requireWorkspaceAccess as second-layer defense.

-- ────────────────────────────────────────────────────────────────
-- skill_runs.canvas_block_id, skill_runs.narration_log
-- ────────────────────────────────────────────────────────────────

ALTER TABLE skill_runs
  ADD COLUMN IF NOT EXISTS canvas_block_id text,
  ADD COLUMN IF NOT EXISTS narration_log   jsonb NOT NULL DEFAULT '[]'::jsonb;

--> statement-breakpoint

-- Partial index on canvas_block_id — most rows have it set (every
-- run that spawned a canvas block), but cancelled/refused/errored
-- runs without a result block leave it NULL. Partial keeps the
-- index narrow + skips the dead-row writes.

CREATE INDEX IF NOT EXISTS skill_runs_canvas_block_idx
  ON skill_runs (canvas_block_id)
  WHERE canvas_block_id IS NOT NULL;
