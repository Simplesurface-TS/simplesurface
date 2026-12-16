-- Migration 0055: per-workspace conversational-engine override (Phase 2a).
--
-- The Moe rebuild's safe-rollout knob. moe_admin_config.conversational_engine
-- (migration 0054) is the GLOBAL default; this table is the per-workspace
-- override that lets us opt a single test workspace into the data-driven
-- ("experts") engine, validate it, and expand — never a big-bang cutover.
-- Resolution chain (see lib/moe/engine-resolver.ts):
--   workspace_moe_engine.engine  ??  moe_admin_config.conversational_engine  ??  'skills'
--
-- RLS posture: members may READ their workspace's engine (the runtime
-- resolves it inside the run's withRLS tx). Writes are ADMIN-ONLY via
-- adminDb (BYPASSRLS) — flipping a workspace's engine is a platform
-- rollout decision, not a member action — so there is NO write policy
-- and only a SELECT grant for the runtime role. Mirrors migration 0027's
-- member-read pattern, minus member writes.
--
-- Idempotent (CREATE ... IF NOT EXISTS, policy guarded by pg_policies)
-- per the replay discipline used by the other migrations.

CREATE TABLE IF NOT EXISTS workspace_moe_engine (
  workspace_id       uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  engine             text NOT NULL,
  updated_by_user_id uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'workspace_moe_engine_engine_check'
  ) THEN
    ALTER TABLE workspace_moe_engine
      ADD CONSTRAINT workspace_moe_engine_engine_check
        CHECK (engine IN ('skills', 'experts'));
  END IF;
END
$$;

--> statement-breakpoint

ALTER TABLE workspace_moe_engine ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_moe_engine FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

-- Members may READ their workspace's engine. No WITH CHECK / write policy:
-- writes go through adminDb (BYPASSRLS) only.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'workspace_moe_engine'
      AND policyname = 'workspace_moe_engine_member_read'
  ) THEN
    CREATE POLICY workspace_moe_engine_member_read
      ON workspace_moe_engine
      FOR SELECT
      USING (
        workspace_id IN (
          SELECT workspace_id FROM workspace_members
          WHERE user_id = app_current_user_id()
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT ON workspace_moe_engine TO blitz_api_app;
