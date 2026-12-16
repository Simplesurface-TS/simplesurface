-- Migration 0026: skill_runs feedback columns.
--
-- Sprint 16.5 §3.5 Day 4 (LLMOps slice). Adds three nullable columns
-- to `skill_runs` so the analyst can rate any completed skill run.
-- These columns become the seed dataset for Sprint 17's eval harness
-- (Plan §10 — "Sprint 17 (Eval harness) consumes the feedback data
-- from 16.5 as eval-set seed").
--
-- Columns added:
--   * feedback_score smallint     — -1 (thumbs down) | 0 (neutral) | +1 (thumbs up)
--   * feedback_text  text         — optional free-text "tell us why"
--   * feedback_at    timestamptz  — when the analyst left the rating
--
-- Why three columns instead of a normalized `skill_run_feedback` table:
--   - One row per skill_run (not one row per rating event) — analysts
--     change their mind once or twice per run; we don't need a full
--     audit trail.
--   - Sprint 17 reads these alongside the input/output payloads in a
--     single SELECT, so denormalization keeps the eval harness query
--     boring.
--   - Should a richer feedback shape emerge (multi-axis rubric, comment
--     threads), Sprint 17+ can split into a normalized table without
--     touching this column — the column becomes the "latest score"
--     view, the table becomes the audit log.
--
-- Why nullable + no DEFAULT:
--   - Existing skill_runs rows have no feedback. NULL means "no rating
--     given" — distinct from feedback_score = 0 (a deliberate neutral
--     rating). The eval harness filters on `feedback_score IS NOT NULL`
--     to find rated runs.
--   - Adding a NOT NULL column with a backfill default would couple
--     this migration to a backfill cutover for no analyst-visible
--     gain.
--
-- Why a CHECK constraint on feedback_score:
--   - The web client only ever submits -1 / 0 / +1; the constraint
--     defends against a buggy client (or future endpoint variant)
--     persisting an out-of-range value that breaks the eval harness's
--     downstream aggregation queries.
--
-- RLS posture:
--   - skill_runs already has RLS forced (migration 0024). The feedback
--     columns inherit that policy — only the workspace's members can
--     read/write feedback on their workspace's runs. The endpoint in
--     `apps/api/src/routes/workspaces/skill-runs.ts` runs inside
--     `withRLS` and additionally calls `requireWorkspaceAccess`, so
--     the double-layer breach pattern from moe-runs.ts holds.
--
-- Idempotency: ADD COLUMN IF NOT EXISTS + ADD CONSTRAINT IF NOT EXISTS.
-- Re-running on a caught-up DB is a no-op (the safety net every Sprint
-- 14 B1 replay step relies on).

-- ────────────────────────────────────────────────────────────────
-- skill_runs.feedback_*
-- ────────────────────────────────────────────────────────────────

ALTER TABLE skill_runs
  ADD COLUMN IF NOT EXISTS feedback_score smallint,
  ADD COLUMN IF NOT EXISTS feedback_text  text,
  ADD COLUMN IF NOT EXISTS feedback_at    timestamptz;

--> statement-breakpoint

-- CHECK constraint: only -1, 0, +1 allowed (or NULL for "no rating").
-- DO block makes the constraint addition idempotent — Postgres
-- 15+ has `ADD CONSTRAINT IF NOT EXISTS` for some constraint kinds
-- but NOT for CHECK; the catalog lookup pattern is the portable fix.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'skill_runs_feedback_score_range'
  ) THEN
    ALTER TABLE skill_runs
      ADD CONSTRAINT skill_runs_feedback_score_range
        CHECK (feedback_score IS NULL OR feedback_score IN (-1, 0, 1));
  END IF;
END
$$;

--> statement-breakpoint

-- Index: Sprint 17 eval harness will SELECT feedback_score IS NOT NULL
-- across the whole table. A partial index keeps the index narrow
-- (rated runs are a small fraction of total runs) and avoids
-- bloating the table-scan plan for routine writes.

CREATE INDEX IF NOT EXISTS skill_runs_feedback_idx
  ON skill_runs (workspace_id, feedback_at DESC)
  WHERE feedback_score IS NOT NULL;
