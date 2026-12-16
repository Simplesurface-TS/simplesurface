-- Migration 0068: moe_run_spawn_artifacts — durable record of spawn_canvas_block
-- artifacts (Inc 8.7-web-2, full reload-resume / server-side canvas persistence).
--
-- The problem: canvas artifact materialization is CLIENT-DRIVEN. The
-- `spawn_canvas_block` Moe tool EMITS a `canvas:block-spawned` SSE event with a
-- server-minted block id but persists NOTHING durable — the client applies the
-- event (addBlock → debounced autosave into canvas_states). So a spawn that
-- fires AFTER a full page reload (while the run keeps generating under grace
-- keep-alive, with no client listening) is lost forever: no client materialized
-- it, nothing autosaved it. Skill results don't have this gap — skill_runs.output_json
-- is already durable + indexed by moe_run_id — so this table closes the ONE
-- genuinely-unpersisted artifact channel.
--
-- The client DRAINS this table (+ completed skill_runs) on reload via a new
-- read-only endpoint and re-materializes through the existing block builders,
-- deduped by block_id. The SERVER never writes canvas_states (the client's
-- versioned spatial doc); the client's own next autosave folds recovered
-- blocks in. This row is the durable source for the after-reload case.
--
-- block_id = the server-minted UUID from spawn_canvas_block (kept as `text` to
-- mirror the existing skill_runs.canvas_block_id typing and avoid coupling to
-- a uuid() default). UNIQUE(workspace_id, block_id) makes a server-side
-- SSE-reconnect re-emit of the same spawn a no-op insert (ON CONFLICT DO NOTHING).
--
-- RLS: workspace-member shared, IDENTICAL to skill_runs / canvas_states (the
-- unified posture from migration 0038) — any member who can see the workspace's
-- canvas can recover its artifacts. Grants to BOTH blitz_app + blitz_api_app to
-- match skill_runs (the sibling the drain query reads alongside it on the same
-- connection). FORCE RLS so even the table owner is policy-bound.
--
-- FK cascades: workspace_id, moe_run_id, AND user_id all ON DELETE
-- CASCADE — user_id matches skill_runs (migration 0024) so a DPDP
-- user data-purge wipes their artifacts rather than hitting a FK
-- RESTRICT; the row is meaningless without its canvas/run/author.
--
-- Idempotency: CREATE TABLE / INDEX IF NOT EXISTS; CREATE POLICY guarded.

CREATE TABLE IF NOT EXISTS moe_run_spawn_artifacts (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id                uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id                     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  moe_run_id                  uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  block_id                    text NOT NULL,
  block_type                  text NOT NULL,
  title                       text,
  content                     jsonb NOT NULL,
  geometry                    jsonb NOT NULL,
  source_message_sequence_num integer,
  created_at                  timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- A re-emit of the same spawn (server-side SSE reconnect/retry race) must not
-- create a duplicate row — the drain query returns one row per server block id.
CREATE UNIQUE INDEX IF NOT EXISTS moe_run_spawn_artifacts_ws_block_unique
  ON moe_run_spawn_artifacts (workspace_id, block_id);

--> statement-breakpoint

-- Backs the run-scoped drain query (mirrors skill_runs_moe_run_idx).
CREATE INDEX IF NOT EXISTS moe_run_spawn_artifacts_run_idx
  ON moe_run_spawn_artifacts (moe_run_id);

--> statement-breakpoint

ALTER TABLE moe_run_spawn_artifacts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_run_spawn_artifacts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Workspace-member shared, identical to skill_runs_isolation (migration 0038).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_run_spawn_artifacts'
      AND policyname = 'moe_run_spawn_artifacts_isolation'
  ) THEN
    CREATE POLICY moe_run_spawn_artifacts_isolation ON moe_run_spawn_artifacts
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

-- Without grants the policy never runs (the role can't touch the table at all).
GRANT SELECT, INSERT, UPDATE, DELETE ON moe_run_spawn_artifacts TO blitz_app, blitz_api_app;
