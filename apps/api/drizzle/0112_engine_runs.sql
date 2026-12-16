-- Migration 0112: engine_runs + engine_run_events — the staging-only engine test bench
-- (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.3, §3 Round 1).
--
-- Both tables are admin-only, same posture as 0095_admin_cost_inputs: RLS enabled + forced,
-- NO policy at all (deny-by-default), no GRANT to blitz_api_app. Only adminDb
-- (blitz_migrator, BYPASSRLS) ever reads or writes them — the engine-runs job and the
-- forthcoming /admin/engine-runs routes (Round 2). This is a disposable team-only test bench,
-- never a product surface (§2.3 "why not reuse", §6 risk 10).
--
-- engine_runs: one row per engine run (one Cloud Run Job execution, §1 decision 1). A partial
-- unique index allows only one queued-or-running row at a time (§2.5 "one run at a time" keeps
-- a budget race small).
--
-- engine_run_events: one row per engine event AND per paid call (the sink's ordered log, §3
-- db-sink.ts), keyed by (run_id, seq) so the admin page's poll
-- (`GET /admin/engine-runs/:id?after=<seq>`) can resume from any point with no gaps or dupes.

CREATE TABLE IF NOT EXISTS engine_runs (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id               TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'queued',
  stop_reason           TEXT,
  error                 TEXT,
  cap_usd               NUMERIC(10, 4) NOT NULL,
  estimate              JSONB,
  spent_usd             NUMERIC(10, 4) NOT NULL DEFAULT 0,
  started_by_user_id    UUID REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at            TIMESTAMPTZ,
  finished_at           TIMESTAMPTZ,
  heartbeat_at          TIMESTAMPTZ,
  stop_requested_at     TIMESTAMPTZ,
  execution             TEXT,
  engine_commit         TEXT,
  results               JSONB,
  scorecard             JSONB,
  artifacts_uri         TEXT,
  CONSTRAINT engine_runs_status_chk CHECK (
    status IN ('queued', 'running', 'done', 'stopped', 'cancelled', 'failed', 'interrupted')
  ),
  CONSTRAINT engine_runs_cap_usd_chk CHECK (cap_usd > 0),
  CONSTRAINT engine_runs_spent_usd_chk CHECK (spent_usd >= 0)
);

--> statement-breakpoint

-- Only one queued-or-running run at a time (§2.5): a unique index on the constant `TRUE`,
-- filtered to the two active statuses, so at most one row can ever satisfy the filter — the
-- standard Postgres "partial unique on a constant" trick for a singleton-while-active row.
CREATE UNIQUE INDEX IF NOT EXISTS engine_runs_one_active_uidx
  ON engine_runs ((TRUE))
  WHERE status IN ('queued', 'running');

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS engine_runs_created_at_idx ON engine_runs (created_at DESC);

--> statement-breakpoint

ALTER TABLE engine_runs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE engine_runs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: no policy, no GRANT to blitz_api_app; only adminDb reads/writes.

CREATE TABLE IF NOT EXISTS engine_run_events (
  run_id      UUID NOT NULL REFERENCES engine_runs(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  ms          INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (run_id, seq)
);

--> statement-breakpoint

ALTER TABLE engine_run_events ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE engine_run_events FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default, same posture as engine_runs above — no policy, no GRANT to blitz_api_app.
