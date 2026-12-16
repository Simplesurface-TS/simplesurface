-- Migration 0005: Row-Level Security policies for workspace isolation.
--
-- Defence-in-depth: even if app-level authz has a bug, the database
-- itself enforces that a user can only read/write rows in workspaces
-- where they have a membership row.
--
-- Pattern: before each query, the app does:
--   BEGIN;
--   SELECT set_config('app.current_user_id', '<uuid>', true);
--   <query>
--   COMMIT;
--
-- set_config with is_local=true scopes the variable to the current
-- transaction. When the transaction ends, the variable is cleared.
-- This is safe with connection pooling.
--
-- Tables protected: workspace_members, canvas_states, document_states,
-- files.
--
-- Tables NOT protected:
--   - users: app-level, not workspace-scoped
--   - workspaces: ownership checked in app code; no workspace_id FK
--   - canvas_templates: global/builtin, not workspace-scoped
--
-- The API currently connects as the Cloud SQL "postgres" superuser,
-- which bypasses RLS by default. These policies become enforced when
-- we tighten to a least-privilege role (add FORCE ROW LEVEL SECURITY
-- at that point). Until then they exist as dormant defence-in-depth.

--> statement-breakpoint

-- Helper function: returns the current user id from the session
-- variable. Returns NULL if unset, which makes all policies deny
-- by default (safe fail-closed).
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

--> statement-breakpoint

-- workspace_members: user can only see memberships in workspaces
-- they themselves belong to.
ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_members_isolation ON workspace_members
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );

--> statement-breakpoint

-- canvas_states: user can only access canvases in their workspaces.
ALTER TABLE canvas_states ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY canvas_states_isolation ON canvas_states
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );

--> statement-breakpoint

-- document_states: user can only access documents in their workspaces.
ALTER TABLE document_states ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY document_states_isolation ON document_states
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );

--> statement-breakpoint

-- files: user can only access files in their workspaces.
ALTER TABLE files ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY files_isolation ON files
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );
