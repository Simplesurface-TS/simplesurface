-- Migration 0117: file_jobs — the Document Engine's offers and jobs (release #73, LEAD-CONTRACT.md §1, §3).
--
-- One table, two kinds of row (apps/api/src/lib/file-jobs.ts):
--   kind = 'offer'  what a file would be before anything runs; status open | started | declined.
--   kind = 'job'    one making of a file from an offer; status running | done | failed | stopped.
-- A running job beats heartbeat_at every 15 s. On API start (and when read) a running job whose beat is stale is
-- marked failed with nothing charged. The one ledger line is written only when a job is done (charged_usd).
-- Replaces the GCS job JSON of lib/deck-jobs.ts.
--
-- At most one running job per report and format: a partial unique index, so two clicks cannot start two.
--
-- RLS: workspace membership (user_is_workspace_member, SECURITY DEFINER, as moe_runs). The startup sweep runs
-- with adminDb (BYPASSRLS).
--
-- Idempotency: CREATE ... IF NOT EXISTS, guarded CREATE POLICY.

CREATE TABLE IF NOT EXISTS file_jobs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL,
  offer_id            uuid,
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id           uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  document_id         uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  format              text NOT NULL,
  status              text NOT NULL,
  step_index          integer NOT NULL DEFAULT 0,
  estimate_usd        numeric(10, 6) NOT NULL DEFAULT 0,
  quote_usd           numeric(10, 6) NOT NULL DEFAULT 0,
  spent_usd           numeric(10, 6) NOT NULL DEFAULT 0,
  charged_usd         numeric(10, 6) NOT NULL DEFAULT 0,
  result_document_id  uuid REFERENCES documents(id) ON DELETE SET NULL,
  snapshot_path       text,
  snapshot_at         timestamptz,
  stop_requested      boolean NOT NULL DEFAULT false,
  heartbeat_at        timestamptz,
  detail              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  CONSTRAINT file_jobs_kind_chk CHECK (kind IN ('offer', 'job')),
  CONSTRAINT file_jobs_format_chk CHECK (format IN ('docx', 'pptx', 'xlsx', 'pdf')),
  CONSTRAINT file_jobs_status_chk CHECK (
    (kind = 'offer' AND status IN ('open', 'started', 'declined'))
    OR (kind = 'job' AND status IN ('running', 'done', 'failed', 'stopped'))
  ),
  CONSTRAINT file_jobs_usd_chk CHECK (
    estimate_usd >= 0 AND quote_usd >= 0 AND spent_usd >= 0 AND charged_usd >= 0
  )
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS file_jobs_thread_created_idx ON file_jobs (thread_id, created_at);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS file_jobs_one_running_uidx
  ON file_jobs (document_id, format)
  WHERE kind = 'job' AND status = 'running';

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS file_jobs_running_heartbeat_idx
  ON file_jobs (heartbeat_at)
  WHERE kind = 'job' AND status = 'running';

--> statement-breakpoint

ALTER TABLE file_jobs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE file_jobs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'file_jobs'
      AND policyname = 'file_jobs_isolation'
  ) THEN
    CREATE POLICY file_jobs_isolation ON file_jobs
      USING (user_is_workspace_member(file_jobs.workspace_id, app_current_user_id()))
      WITH CHECK (user_is_workspace_member(file_jobs.workspace_id, app_current_user_id()));
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON file_jobs TO blitz_app, blitz_api_app;
