-- Migration 0087: scoping substrate — moe_run_plans + moe_run_plan_stages
-- (redesign PR-3, ships DARK behind MOE_SCOPING_LANE).
--
-- The scoping lane turns a heavy/constructed research ask into a
-- findable-first PLAN the analyst approves before the expensive work runs:
-- a preliminary cited answer, a gap map, and a set of quoted STAGES. These
-- two tables are the durable spine of that plan — one plan per
-- conversation (run), N ordered stages under it.
--
-- Keyed to a run (run_id = the conversation id). The plan outlives any
-- single streamed turn: propose finalizes one run, each stage approval is
-- a fresh /moe/run POST, and the plan row threads them together. A re-scope
-- abandons the old plan and inserts a fresh one, so the "one live plan per
-- run" uniqueness is PARTIAL (excludes abandoned).
--
-- RLS: workspace-member shared, IDENTICAL to moe_run_spawn_artifacts /
-- skill_runs (migration 0068 / 0038) — any member who can see the
-- conversation can see its plan. FORCE RLS so even the table owner is
-- policy-bound. Grants to blitz_app + blitz_api_app.
--
-- Idempotency: CREATE TABLE / INDEX IF NOT EXISTS; CREATE POLICY guarded.

CREATE TABLE IF NOT EXISTS moe_run_plans (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id              uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- proposed | executing | paused | completed | abandoned
  status              text NOT NULL DEFAULT 'proposed',
  -- ScopingProposal snapshot: findings[] (cited), gaps[], stage outlines.
  proposal            jsonb NOT NULL,
  current_stage_index integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- One LIVE plan per conversation. Partial (excludes abandoned) so a
-- re-scope can insert a fresh plan after abandoning the prior one.
CREATE UNIQUE INDEX IF NOT EXISTS moe_run_plans_run_live_uidx
  ON moe_run_plans (run_id)
  WHERE status <> 'abandoned';

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_run_plan_stages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id        uuid NOT NULL REFERENCES moe_run_plans(id) ON DELETE CASCADE,
  stage_index    integer NOT NULL,
  title          text NOT NULL,
  objective      text NOT NULL DEFAULT '',
  -- pending | running | completed | skipped | stopped
  status         text NOT NULL DEFAULT 'pending',
  -- Server-computed credit quote (the model never prices).
  quote_credits  integer NOT NULL,
  spent_credits  integer NOT NULL DEFAULT 0,
  -- Loop budgets this stage runs under (rounds + search fan-out cap).
  max_rounds     integer NOT NULL,
  search_budget  integer NOT NULL,
  -- Checkpoint payload once the stage ends: found[], sourceIds[], artifactIds[].
  result_summary jsonb,
  started_at     timestamptz,
  ended_at       timestamptz,
  UNIQUE (plan_id, stage_index)
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_run_plans_run_idx ON moe_run_plans (run_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_run_plan_stages_plan_idx ON moe_run_plan_stages (plan_id);

--> statement-breakpoint

ALTER TABLE moe_run_plans ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_run_plans FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_run_plans'
      AND policyname = 'moe_run_plans_isolation'
  ) THEN
    CREATE POLICY moe_run_plans_isolation ON moe_run_plans
      USING (
        workspace_id IN (
          SELECT wm.workspace_id FROM workspace_members wm
          WHERE wm.user_id = app_current_user_id()
        )
        OR workspace_id IN (
          SELECT w.id FROM workspaces w
          WHERE w.org_id = app_current_org_id()
        )
      )
      WITH CHECK (
        workspace_id IN (
          SELECT wm.workspace_id FROM workspace_members wm
          WHERE wm.user_id = app_current_user_id()
        )
        OR workspace_id IN (
          SELECT w.id FROM workspaces w
          WHERE w.org_id = app_current_org_id()
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

ALTER TABLE moe_run_plan_stages ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_run_plan_stages FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Stages inherit visibility from their parent plan: a member who can see
-- the plan can see its stages. Keyed through plan_id → moe_run_plans (whose
-- own policy resolves workspace membership), so the two tables can never
-- disagree on who sees what.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_run_plan_stages'
      AND policyname = 'moe_run_plan_stages_isolation'
  ) THEN
    CREATE POLICY moe_run_plan_stages_isolation ON moe_run_plan_stages
      USING (
        plan_id IN (SELECT p.id FROM moe_run_plans p)
      )
      WITH CHECK (
        plan_id IN (SELECT p.id FROM moe_run_plans p)
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_run_plans TO blitz_app, blitz_api_app;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_run_plan_stages TO blitz_app, blitz_api_app;
