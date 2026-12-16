-- Migration 0133: the Team thread (K6, collaboration; approved by the lead, 29 Oct).
--
-- workspace_messages holds the lines people write to each other in a workspace's Team thread. Every member writes
-- there, Can view too; Moe never reads it. There is no live channel: the web re-reads the thread on focus and on
-- Refresh, since a cursor (created_at, id).
--
-- RLS: a member of the workspace reads its lines, and inserts a line only as themselves. No UPDATE or DELETE policy,
-- and both privileges are revoked from the runtime roles (the schema's default privileges would grant them): in V1 a
-- line, once written, stays. The rows go with the workspace (ON DELETE CASCADE); erasing a person deletes theirs
-- (lib/erase-user.ts, on adminDb).
--
-- Who pays (K6) needs no column. The ledger row a run's charge writes, credit_ledger, already carries who asked:
-- spent_by_user_id (migration 0053), set from the asker at settlement whichever balance pays. metered_usage_events
-- carries the asker in user_id and the paying account in account_id.
--
-- Additive and online: a new empty table, its index and its policies. Re-runnable: IF NOT EXISTS everywhere, DROP
-- POLICY IF EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS workspace_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  author_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_messages_text_chk CHECK (length(btrim(text)) > 0)
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_messages_ws_created_idx
  ON workspace_messages (workspace_id, created_at);

--> statement-breakpoint

ALTER TABLE workspace_messages ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_messages FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_messages_select ON workspace_messages;

--> statement-breakpoint

CREATE POLICY workspace_messages_select ON workspace_messages
  FOR SELECT
  USING (user_is_workspace_member(workspace_id, app_current_user_id()));

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_messages_insert ON workspace_messages;

--> statement-breakpoint

CREATE POLICY workspace_messages_insert ON workspace_messages
  FOR INSERT
  WITH CHECK (
    author_id = app_current_user_id()
    AND user_is_workspace_member(workspace_id, app_current_user_id())
  );

--> statement-breakpoint

GRANT SELECT, INSERT ON workspace_messages TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE UPDATE, DELETE ON workspace_messages FROM blitz_app, blitz_api_app;
