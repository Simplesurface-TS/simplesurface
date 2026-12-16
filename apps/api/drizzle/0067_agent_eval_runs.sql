-- Migration 0067: agent_eval_runs — Studio "readiness check" results (Moe
-- Studio, Phase 7 / Inc 7.2g).
--
-- Each row is one on-demand readiness check on an agent: static config checks
-- (validity + publish status) plus a cheap LLM-assisted review of whether the
-- agent's instructions actually reach its enabled skills. Persisted so the
-- editor can show the latest result AND diff against the prior run to flag
-- regressions ("a skill that used to look reachable no longer does").
--
-- Owner-scoped RLS, same posture as `agents` (migration 0057): ENABLE + FORCE;
-- single owner policy on owner_user_id = app_current_user_id(). owner_user_id
-- is denormalised from the parent agent for the gate; agent_id is FK-less
-- (knowledge-package boundary). The full report is stored as jsonb; `score`
-- is the headline traffic-light; `cost_usd` is the (small, classify-only) LLM
-- spend for the run.
--
-- Idempotency: CREATE TABLE / INDEX IF NOT EXISTS; CREATE POLICY guarded.

CREATE TABLE IF NOT EXISTS agent_eval_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id        uuid NOT NULL,
  owner_user_id   uuid NOT NULL,
  -- 'green' | 'amber' | 'red' — the headline readiness verdict.
  score           varchar(8) NOT NULL,
  -- Full structured report (static checks + per-skill assessments + notes).
  report          jsonb NOT NULL,
  -- LLM spend for this run (classify-only; typically a cent or two).
  cost_usd        numeric(10, 4) NOT NULL DEFAULT 0,
  ran_at          timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS agent_eval_runs_agent_idx
  ON agent_eval_runs (agent_id, ran_at DESC);

--> statement-breakpoint

ALTER TABLE agent_eval_runs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE agent_eval_runs FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'agent_eval_runs'
      AND policyname = 'agent_eval_runs_owner_access'
  ) THEN
    CREATE POLICY agent_eval_runs_owner_access
      ON agent_eval_runs
      USING (owner_user_id = app_current_user_id())
      WITH CHECK (owner_user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_eval_runs TO blitz_api_app;
