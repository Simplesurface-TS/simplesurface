-- Migration 0130: one RLS model, members only (K2, collaboration security floor; approved by the lead, 29 Oct).
--
-- Why: two rule shapes were mixed. `documents`, `simple_docs` and `workspace_egress_denyterms` let in only a
-- workspace's members (0006, 0110, 0063). The tables below also let in anyone acting under the workspace's company
-- (`workspaces.org_id = app_current_org_id()`: migrations 0011, 0014, 0031, 0038, 0068, 0087). Nobody shares a
-- workspace yet, so it never mattered. Once a second person can be in a company and a workspace, one route that forgot
-- `requireWorkspaceAccess` would hand a colleague another person's chats and canvas. This migration removes every
-- "same company" branch: you see a workspace's rows when you are its member, the same rule the app applies.
--
-- It also closes the self-insert hole in `workspace_members` (0012 let `user_id = me` write a row into ANY
-- workspace) and its UPDATE twin (a member could set their own row's role to 'owner'):
--   SELECT  your own rows, and the rows of workspaces you are a member of (co-members see each other, which the
--           People list needs; before, only same-company users saw other members' rows).
--   INSERT  the workspace's owner adds a row; or the caller writes their own OWNER row into a workspace whose
--           `owner_id` is them (the creation paths: POST /workspaces, the share-link copy, the template clone).
--   UPDATE  the owner changes any row; a member changes their own row (position, folder) but never its role.
--   DELETE  your own row (leave), or as owner anyone's.
--
-- `workspaces` keeps a creation branch: INSERT ... RETURNING checks USING before the creator's member row exists, so
-- the creator (`owner_id = me`) passes USING, and a new row still needs `org_id = app_current_org_id()` as before.
--
-- Unchanged: `moe_messages` and `moe_run_plan_stages` read through `moe_runs` / `moe_run_plans` in their policies,
-- so they become members-only with their parents. `moe_runs` stays per workspace, not per person: chats are private
-- by the routes (K2), which keeps Moe's own workspace reads working.
--
-- The org-pooled concurrent-run cap counted the company's running runs through the old org branch. It now counts
-- through `app_org_running_moe_runs`, which answers only for the caller's own active org.
--
-- The new SECURITY DEFINER helpers follow 0013 (STABLE, fixed search_path, no PUBLIC execute) and take no user id:
-- each answers only about the caller (`app_current_user_id()` / `app_current_org_id()`). A STABLE function reads the
-- statement's snapshot, so in an UPDATE's WITH CHECK `app_current_workspace_role` is the role BEFORE the update: that
-- is what pins a member's own role.
--
-- Online and additive: no table rewrite, no data change. DROP + CREATE POLICY per table (Postgres has no ALTER POLICY
-- for the expressions) inside the migration's one transaction, so no request sees a table without its policy.
-- Re-runnable: CREATE OR REPLACE for the functions, DROP POLICY IF EXISTS before every CREATE POLICY.

-- Helpers

CREATE OR REPLACE FUNCTION app_current_workspace_role(_workspace_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  -- The caller's role in the workspace, or NULL when they are not a member.
  SELECT role FROM workspace_members
  WHERE workspace_id = _workspace_id AND user_id = app_current_user_id()
  LIMIT 1;
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION app_current_workspace_role(uuid) FROM PUBLIC;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_current_workspace_role(uuid) TO blitz_api_app, blitz_migrator;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_is_workspace_owner(_workspace_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS(
    SELECT 1 FROM workspace_members
    WHERE workspace_id = _workspace_id AND user_id = app_current_user_id() AND role = 'owner'
  );
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION app_is_workspace_owner(uuid) FROM PUBLIC;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_is_workspace_owner(uuid) TO blitz_api_app, blitz_migrator;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_owns_workspace_row(_workspace_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  -- The caller is the workspace's owner_id: true from the moment they insert it, before their member row exists.
  SELECT EXISTS(
    SELECT 1 FROM workspaces
    WHERE id = _workspace_id AND owner_id = app_current_user_id()
  );
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION app_owns_workspace_row(uuid) FROM PUBLIC;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_owns_workspace_row(uuid) TO blitz_api_app, blitz_migrator;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_org_running_moe_runs(_org_id uuid) RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  -- Running Moe runs across every workspace of the caller's ACTIVE org (the org-pooled concurrent-run cap,
  -- lib/credits/concurrency-cap.ts). Any other org answers 0.
  SELECT CASE WHEN _org_id IS NOT NULL AND _org_id = app_current_org_id() THEN (
    SELECT count(*)::int FROM moe_runs r
    JOIN workspaces w ON w.id = r.workspace_id
    WHERE w.org_id = _org_id AND r.status = 'running'
  ) ELSE 0 END;
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION app_org_running_moe_runs(uuid) FROM PUBLIC;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_org_running_moe_runs(uuid) TO blitz_api_app, blitz_migrator;

--> statement-breakpoint

-- workspaces

DROP POLICY IF EXISTS workspaces_isolation ON workspaces;

--> statement-breakpoint

CREATE POLICY workspaces_isolation ON workspaces
  FOR ALL
  USING (
    user_is_workspace_member(workspaces.id, app_current_user_id())
    OR workspaces.owner_id = app_current_user_id()
  )
  WITH CHECK (
    user_is_workspace_member(workspaces.id, app_current_user_id())
    OR (
      workspaces.owner_id = app_current_user_id()
      AND workspaces.org_id = app_current_org_id()
    )
  );

--> statement-breakpoint

-- workspace_members

DROP POLICY IF EXISTS workspace_members_isolation ON workspace_members;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_members_select ON workspace_members;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_members_insert ON workspace_members;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_members_update ON workspace_members;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_members_delete ON workspace_members;

--> statement-breakpoint

CREATE POLICY workspace_members_select ON workspace_members
  FOR SELECT
  USING (
    user_id = app_current_user_id()
    OR user_is_workspace_member(workspace_id, app_current_user_id())
  );

--> statement-breakpoint

CREATE POLICY workspace_members_insert ON workspace_members
  FOR INSERT
  WITH CHECK (
    app_is_workspace_owner(workspace_id)
    OR (
      user_id = app_current_user_id()
      AND role = 'owner'
      AND app_owns_workspace_row(workspace_id)
    )
  );

--> statement-breakpoint

CREATE POLICY workspace_members_update ON workspace_members
  FOR UPDATE
  USING (
    user_id = app_current_user_id()
    OR app_is_workspace_owner(workspace_id)
  )
  WITH CHECK (
    app_is_workspace_owner(workspace_id)
    OR (
      user_id = app_current_user_id()
      AND role = app_current_workspace_role(workspace_id)
    )
  );

--> statement-breakpoint

CREATE POLICY workspace_members_delete ON workspace_members
  FOR DELETE
  USING (
    user_id = app_current_user_id()
    OR app_is_workspace_owner(workspace_id)
  );

--> statement-breakpoint

-- moe_runs (per workspace; chats are private in the routes)

DROP POLICY IF EXISTS moe_runs_isolation ON moe_runs;

--> statement-breakpoint

CREATE POLICY moe_runs_isolation ON moe_runs
  FOR ALL
  USING (user_is_workspace_member(moe_runs.workspace_id, app_current_user_id()))
  WITH CHECK (user_is_workspace_member(moe_runs.workspace_id, app_current_user_id()));

--> statement-breakpoint

-- Workspace-scoped tables: the documents shape (0006), a member of the row's workspace

DROP POLICY IF EXISTS canvas_states_isolation ON canvas_states;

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

DROP POLICY IF EXISTS document_states_isolation ON document_states;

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

DROP POLICY IF EXISTS workspace_entities_isolation ON workspace_entities;

--> statement-breakpoint

CREATE POLICY workspace_entities_isolation ON workspace_entities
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

DROP POLICY IF EXISTS workspace_sources_isolation ON workspace_sources;

--> statement-breakpoint

CREATE POLICY workspace_sources_isolation ON workspace_sources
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

DROP POLICY IF EXISTS workspace_facts_isolation ON workspace_facts;

--> statement-breakpoint

CREATE POLICY workspace_facts_isolation ON workspace_facts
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

DROP POLICY IF EXISTS workspace_assumptions_isolation ON workspace_assumptions;

--> statement-breakpoint

CREATE POLICY workspace_assumptions_isolation ON workspace_assumptions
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

DROP POLICY IF EXISTS skill_runs_isolation ON skill_runs;

--> statement-breakpoint

CREATE POLICY skill_runs_isolation ON skill_runs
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

DROP POLICY IF EXISTS moe_run_spawn_artifacts_isolation ON moe_run_spawn_artifacts;

--> statement-breakpoint

CREATE POLICY moe_run_spawn_artifacts_isolation ON moe_run_spawn_artifacts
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

DROP POLICY IF EXISTS moe_run_plans_isolation ON moe_run_plans;

--> statement-breakpoint

CREATE POLICY moe_run_plans_isolation ON moe_run_plans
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
