-- Migration 0128: workflow_jobs — a workflow run as a background job (feat/workflows, apps/api/src/workflows/jobs.ts).
--
-- One row per job, from its Start card to its end:
--   offered     the steps above the Gate ran inside Moe's turn (billed on that turn); the Start card waits.
--   running     Start pressed: the steps below the Gate run in the API's background, beating heartbeat_at every 15 s.
--   done | failed | stopped | capped | interrupted     how it ended. "Start the rest" (resume) sets it running again.
--   declined    "Not now" on the Start card.
-- `state` is the runner's saved state (every step and every fan-out item, saved as each finishes), so a resume, on any
-- instance, keeps the finished items and runs the rest.
--
-- Billing (CEO, 22 Oct): a job charges everything metered up to its stop, failure or end, at cost + the billing
-- margin, never above the cap. Each Start is a `session`; `billed_provider_usd` is what earlier sessions already charged for (provider cost),
-- so a resume charges only what is new. The ledger line's idempotency key is workflow-job:<id>:<session>.
--
-- At most one running job per chat (a partial unique index), so two clicks cannot start two.
--
-- RLS: workspace membership, as file_jobs (0117). The stale sweep runs with adminDb (BYPASSRLS).
--
-- Idempotency: CREATE ... IF NOT EXISTS, guarded CREATE POLICY.

CREATE TABLE IF NOT EXISTS workflow_jobs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id               uuid,
  thread_id            uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  workflow_id          text NOT NULL,
  tier                 text NOT NULL DEFAULT 'casual',
  status               text NOT NULL,
  session              integer NOT NULL DEFAULT 0,
  input                jsonb NOT NULL DEFAULT '{}'::jsonb,
  definition           jsonb NOT NULL DEFAULT '{}'::jsonb,
  state                jsonb NOT NULL DEFAULT '{}'::jsonb,
  estimate_usd         numeric(10, 6) NOT NULL DEFAULT 0,
  cap_usd              numeric(10, 6) NOT NULL DEFAULT 0,
  spent_usd            numeric(10, 6) NOT NULL DEFAULT 0,
  billed_provider_usd  numeric(10, 6) NOT NULL DEFAULT 0,
  charged_usd          numeric(10, 6) NOT NULL DEFAULT 0,
  stop_requested       boolean NOT NULL DEFAULT false,
  heartbeat_at         timestamptz,
  detail               jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  finished_at          timestamptz,
  CONSTRAINT workflow_jobs_status_chk CHECK (
    status IN ('offered', 'running', 'done', 'failed', 'stopped', 'capped', 'interrupted', 'declined')
  ),
  CONSTRAINT workflow_jobs_usd_chk CHECK (
    estimate_usd >= 0 AND cap_usd >= 0 AND spent_usd >= 0 AND billed_provider_usd >= 0 AND charged_usd >= 0
  )
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workflow_jobs_thread_created_idx ON workflow_jobs (thread_id, created_at);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workflow_jobs_one_running_uidx
  ON workflow_jobs (thread_id)
  WHERE status = 'running';

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workflow_jobs_running_heartbeat_idx
  ON workflow_jobs (heartbeat_at)
  WHERE status = 'running';

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workflow_jobs_running_user_idx
  ON workflow_jobs (user_id)
  WHERE status = 'running';

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workflow_jobs_running_org_idx
  ON workflow_jobs (org_id)
  WHERE status = 'running';

--> statement-breakpoint

ALTER TABLE workflow_jobs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workflow_jobs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'workflow_jobs'
      AND policyname = 'workflow_jobs_isolation'
  ) THEN
    CREATE POLICY workflow_jobs_isolation ON workflow_jobs
      USING (user_is_workspace_member(workflow_jobs.workspace_id, app_current_user_id()))
      WITH CHECK (user_is_workspace_member(workflow_jobs.workspace_id, app_current_user_id()));
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_jobs TO blitz_app, blitz_api_app;
