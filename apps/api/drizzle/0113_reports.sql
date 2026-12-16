-- Migration 0113: reports + report_sections, and engine_runs.report_id — whole reports, saved
-- (free-form engine, slice 2).
--
-- A report is one outline (apps/api/src/free-form/reports/<id>.report.json) being written: one row
-- in `reports`, one row per outline section in `report_sections`. Each section's result is written
-- to its row the moment the section finishes, so Stop, a cap or a killed job never loses a finished
-- section. A report can have several engine runs (the first, then each Resume): engine_runs.report_id
-- ties them to it, and that list is the report's history.
--
-- Same admin-only posture as 0112 (engine_runs): RLS enabled + forced, NO policy (deny-by-default),
-- no GRANT to blitz_api_app. Only adminDb (blitz_migrator, BYPASSRLS) reads or writes these tables,
-- from the engine-runs job and the /admin/engine-runs and /admin/reports routes.

CREATE TABLE IF NOT EXISTS reports (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outline_id            TEXT NOT NULL,
  title                 TEXT NOT NULL,
  -- running: a run is queued or running; done: every section is done; incomplete: the last run
  -- ended with sections left (Resume runs them).
  status                TEXT NOT NULL DEFAULT 'running',
  created_by_user_id    UUID REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT reports_status_chk CHECK (status IN ('running', 'done', 'incomplete'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS reports_created_at_idx ON reports (created_at DESC);

--> statement-breakpoint

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE reports FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: no policy, no GRANT to blitz_api_app; only adminDb reads/writes.

CREATE TABLE IF NOT EXISTS report_sections (
  report_id     UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  section_id    TEXT NOT NULL,
  ordinal       INTEGER NOT NULL,
  title         TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'waiting',
  -- The section as written and graded: markdown, numbers with verdicts, not-found list, sources.
  result        JSONB,
  -- What this section has cost across every run that tried it.
  usd           NUMERIC(10, 4) NOT NULL DEFAULT 0,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  error         TEXT,
  PRIMARY KEY (report_id, section_id),
  CONSTRAINT report_sections_state_chk CHECK (
    state IN ('waiting', 'looking', 'done', 'failed', 'stopped')
  ),
  CONSTRAINT report_sections_usd_chk CHECK (usd >= 0)
);

--> statement-breakpoint

ALTER TABLE report_sections ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE report_sections FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default, same posture as reports above — no policy, no GRANT to blitz_api_app.

ALTER TABLE engine_runs ADD COLUMN IF NOT EXISTS report_id UUID REFERENCES reports(id) ON DELETE SET NULL;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS engine_runs_report_id_idx ON engine_runs (report_id) WHERE report_id IS NOT NULL;
