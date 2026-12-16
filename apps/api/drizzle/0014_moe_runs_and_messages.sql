-- Migration 0014: moe_runs + moe_messages — conversation persistence.
--
-- Pre-Sprint-8 state:
--   - `moe_sources` + `moe_citations` already carry `session_id` (the
--     orchestrator's runId) but there's no table to scope "what was
--     this run about". The frontend keeps all chat state in memory
--     and a page reload wipes the conversation.
--
-- This migration adds two tables so every Moe conversation persists:
--
--   * `moe_runs` — one row per conversation. `id` IS the runId that
--     flows through SSE's `run:started` and is already referenced
--     (unforeign) by `moe_sources.session_id` / `moe_citations.
--     session_id`. We deliberately do NOT add FKs from those tables
--     back to `moe_runs.id` — Sprint-5's intent was that sources
--     and citations survive a hard-delete of the conversation; this
--     sprint preserves that semantic. Soft-delete of the run leaves
--     them visible on artifact badges (per Sprint 5/5.1).
--
--   * `moe_messages` — one row per message inside a run. Messages
--     are useless without their run (they're a conversation
--     fragment, not sharable artifacts), so the FK cascades on
--     hard-delete. Soft-delete (run.deleted_at) does NOT cascade —
--     we need the rows around in case an operator restores the run.
--
-- RLS design:
--   - Sprint 7.1/7.2 established the "SECURITY DEFINER helper breaks
--     mutual-recursion" pattern. We reuse `user_is_workspace_member`
--     for both tables' workspace-access gate. `moe_messages`'s
--     policy references `moe_runs` via EXISTS — when evaluated, it
--     triggers `moe_runs_isolation` whose only non-trivial call is
--     the SECURITY DEFINER helper, so there's no recursion back.
--
-- Indexes:
--   - `moe_runs(workspace_id, last_message_at desc) WHERE deleted_at IS NULL`
--     — partial index sized to the sessions-list query's shape.
--   - `moe_runs(user_id, last_message_at desc) WHERE deleted_at IS NULL`
--     — reserved for Sprint 9+ "my recent conversations" surface.
--   - `moe_messages(run_id, sequence_num)` — unique; the history
--     query sorts by sequence_num and appends use `MAX(seq)+1`.
--
-- Idempotency: `IF NOT EXISTS` on CREATE; DROP-IF-EXISTS on policies
-- before the CREATE POLICY statements so re-applying a half-failed
-- migration attempt doesn't trip.

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'running',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  total_input_tokens integer NOT NULL DEFAULT 0,
  total_output_tokens integer NOT NULL DEFAULT 0,
  total_cache_creation_tokens integer NOT NULL DEFAULT 0,
  total_credits_billed integer NOT NULL DEFAULT 0,
  fallback_used boolean NOT NULL DEFAULT false,
  stop_reason text,
  error_message text,
  deleted_at timestamptz,
  -- Status is a free-text column with a CHECK so the set is
  -- documented at the DB layer but the app can extend it later
  -- without a schema migration.
  CONSTRAINT moe_runs_status_check
    CHECK (status IN ('running', 'completed', 'errored', 'aborted'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_runs_workspace_last_message_idx
  ON moe_runs (workspace_id, last_message_at DESC)
  WHERE deleted_at IS NULL;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_runs_user_last_message_idx
  ON moe_runs (user_id, last_message_at DESC)
  WHERE deleted_at IS NULL;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  role text NOT NULL,
  -- Segments match the frontend MessageSegment[] shape defined in
  -- apps/web/components/workspace/moe-prompt.tsx (Sprint 6). The DB
  -- stays agnostic — we validate shape at the API boundary, not
  -- here, so Sprint 9+ can extend the union without a migration.
  segments jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Assistant messages carry the tool_call records for this turn;
  -- user messages leave this as the empty array.
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  sequence_num integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT moe_messages_role_check
    CHECK (role IN ('user', 'assistant')),
  CONSTRAINT moe_messages_sequence_unique
    UNIQUE (run_id, sequence_num)
);

--> statement-breakpoint

-- Index is implicit from the UNIQUE constraint above, but declaring
-- it explicitly documents the access pattern (history fetch sorts by
-- sequence_num asc) and survives a future drop of the constraint.
CREATE INDEX IF NOT EXISTS moe_messages_run_sequence_idx
  ON moe_messages (run_id, sequence_num);

--> statement-breakpoint

-- 3. RLS on moe_runs.
ALTER TABLE moe_runs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_runs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS moe_runs_isolation ON moe_runs;

--> statement-breakpoint

-- USING / WITH CHECK mirror the `workspaces_isolation` shape:
-- read-access is `member-of workspace OR workspace's-org-matches-
-- active-org`; write-access requires org-match. The
-- `user_is_workspace_member` helper is SECURITY DEFINER (Sprint
-- 7.2) and therefore breaks the mutual-recursion cycle with
-- workspace_members.
CREATE POLICY moe_runs_isolation ON moe_runs
  FOR ALL
  USING (
    user_is_workspace_member(moe_runs.workspace_id, app_current_user_id())
    OR moe_runs.workspace_id IN (
      SELECT w.id FROM workspaces w WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    moe_runs.workspace_id IN (
      SELECT w.id FROM workspaces w WHERE w.org_id = app_current_org_id()
    )
  );

--> statement-breakpoint

-- 4. RLS on moe_messages. Policy chain: moe_messages.USING →
-- EXISTS on moe_runs → moe_runs.USING → user_is_workspace_member
-- (SECURITY DEFINER, no further recursion).
ALTER TABLE moe_messages ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_messages FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS moe_messages_isolation ON moe_messages;

--> statement-breakpoint

CREATE POLICY moe_messages_isolation ON moe_messages
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM moe_runs r
      WHERE r.id = moe_messages.run_id
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM moe_runs r
      WHERE r.id = moe_messages.run_id
    )
  );
