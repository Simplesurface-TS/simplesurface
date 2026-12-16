-- Migration 0119: moe_run_steps + moe_bench_results — the Moe bench's turn record and graded results.
--
-- Both tables are admin-only, same posture as 0112_engine_runs: RLS enabled + forced, NO policy at all
-- (deny-by-default), no GRANT to blitz_api_app. Only adminDb (blitz_migrator, BYPASSRLS) reads or writes
-- them: the trace writer (apps/api/src/moe-next/trace.ts) and the /admin/moe/bench routes.
--
-- moe_run_steps: one row per step of one Moe turn (a "round"), written off the answer path when
--   MOE_TRACE=1 and kept 30 days (lib/moe-trace-reap.ts). UNIQUE (run_id, round_id, seq) so a retried
--   flush is idempotent (INSERT ... ON CONFLICT DO NOTHING). Cascades with the run and the workspace.
--   round_id has the same type as moe_messages.round_id (uuid).
--
-- moe_bench_results: one row per graded turn of a bench set. No FKs to runs or workspaces: results outlive
--   the bench workspaces that produced them. created_by is SET NULL on user delete. A re-grade upserts on
--   UNIQUE (run_id, round_id, case_id, turn_index).
--
-- Idempotency: CREATE ... IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS moe_run_steps (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        UUID NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  round_id      UUID NOT NULL,
  workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  parent_seq    INTEGER,
  kind          TEXT NOT NULL,
  label         TEXT NOT NULL,
  started_at    TIMESTAMPTZ NOT NULL,
  ended_at      TIMESTAMPTZ,
  ms            INTEGER NOT NULL DEFAULT 0,
  model         TEXT,
  host          TEXT,
  tokens        JSONB,
  usd           NUMERIC(10, 6) NOT NULL DEFAULT 0,
  input         JSONB,
  output        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT moe_run_steps_kind_chk CHECK (
    kind IN (
      'gate', 'brief', 'ack', 'plan', 'model', 'search', 'read', 'calc', 'write',
      'report', 'file', 'check', 'spend', 'correction', 'source', 'note', 'error', 'done'
    )
  )
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_run_steps_run_round_seq_uidx
  ON moe_run_steps (run_id, round_id, seq);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_run_steps_created_at_idx ON moe_run_steps (created_at);

--> statement-breakpoint

ALTER TABLE moe_run_steps ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_run_steps FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: no policy, no GRANT to blitz_api_app; only adminDb reads/writes.

CREATE TABLE IF NOT EXISTS moe_bench_results (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id      UUID NOT NULL,
  set_id        TEXT NOT NULL,
  set_version   INTEGER NOT NULL,
  case_id       TEXT NOT NULL,
  turn_index    INTEGER NOT NULL,
  run_id        UUID NOT NULL,
  round_id      UUID NOT NULL,
  workspace_id  UUID NOT NULL,
  passed        BOOLEAN NOT NULL,
  checks        JSONB NOT NULL DEFAULT '[]'::jsonb,
  usd           NUMERIC(10, 6) NOT NULL DEFAULT 0,
  ms            INTEGER NOT NULL DEFAULT 0,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_bench_results_turn_uidx
  ON moe_bench_results (run_id, round_id, case_id, turn_index);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_bench_results_set_created_idx
  ON moe_bench_results (set_id, created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_bench_results_batch_idx ON moe_bench_results (batch_id);

--> statement-breakpoint

ALTER TABLE moe_bench_results ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_bench_results FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default, same posture as moe_run_steps above.
