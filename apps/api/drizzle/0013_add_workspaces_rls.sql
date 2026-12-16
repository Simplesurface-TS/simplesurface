-- Migration 0013: enable RLS on the `workspaces` table.
--
-- Sprint 7.1 left `workspaces` RLS-disabled because:
--   (a) direct `fastify.db.insert(workspaces)` callsites in the
--       routes would've broken under the least-privilege runtime
--       role, and
--   (b) the policy design has a subtle chicken-and-egg with
--       workspace creation (creator isn't yet a member of the
--       workspace they're creating).
--
-- Sprint 7.2 closes (a) by wrapping every tenant route's DB work
-- in `withRLS(..., { userId, orgId }, …)`. This migration closes
-- (b) with a two-part design:
--
--   1. A SECURITY DEFINER helper `user_is_workspace_member(ws, u)`
--      so the workspaces policy can test membership WITHOUT
--      re-entering `workspace_members` under RLS. Sprint 7.1's
--      workspace_members policy queries `workspaces` (second
--      branch: org-scoped team visibility). Without the SECURITY
--      DEFINER hop, enabling RLS on workspaces with a direct
--      EXISTS subquery against workspace_members would create a
--      mutual-recursion cycle (workspaces.USING → workspace_members
--      → workspaces → …). Postgres catches that and errors with
--      `infinite recursion detected in policy for relation`.
--
--   2. The policy admits READS when the caller is a member OR the
--      workspace is in the caller's active org. It admits WRITES
--      only when `org_id = app_current_org_id()`. That's strictly
--      tighter than the read branch: a member of a workspace they
--      don't currently have active-org-focus on can still READ it
--      (useful when the client is navigating between orgs), but
--      cannot PATCH / UPDATE / DELETE-attempt a row with a
--      mismatched org_id. Cross-org workspace INSERTs are
--      rejected by Postgres at RLS time even before app-level
--      checks see them.
--
-- Lifecycle of POST /workspaces under this policy:
--   - withRLS opens tx with {userId, orgId} session vars.
--   - INSERT workspaces(org_id = :orgId) → WITH CHECK matches
--     (:orgId = app_current_org_id()).
--   - RETURNING * triggers USING: the SECURITY DEFINER membership
--     check returns false (no members yet). The OR branch
--     (org_id = app_current_org_id()) passes.
--   - INSERT workspace_members(user_id = :userId) → Sprint 7.1's
--     workspace_members policy admits via `user_id =
--     app_current_user_id()`.
-- Both rows land atomically.
--
-- Idempotency: the function is `CREATE OR REPLACE`; the policy is
-- dropped-if-exists before recreation; ENABLE/FORCE are
-- idempotent.

--> statement-breakpoint

-- 1. SECURITY DEFINER membership check.
--
-- Runs with the OWNER's privileges (the migrator / superuser that
-- created it), which means it bypasses the caller's RLS on
-- workspace_members. Safe because the function signature is
-- narrow: (workspace_id, user_id) → boolean. It exposes exactly
-- one bit of information per (ws, user) pair, and only to callers
-- that already know both ids.
--
-- STABLE so PG can inline / memoise the call within a single
-- query. SET search_path is the standard SECURITY DEFINER hardening:
-- prevents a schema hijack attack where a caller-controlled search
-- path resolves `workspace_members` to a crafted relation.
CREATE OR REPLACE FUNCTION user_is_workspace_member(
  _workspace_id uuid,
  _user_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT EXISTS(
    SELECT 1 FROM workspace_members
    WHERE workspace_id = _workspace_id
      AND user_id = _user_id
  );
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION user_is_workspace_member(uuid, uuid) FROM PUBLIC;

--> statement-breakpoint

-- The runtime role + the migrator role both need EXECUTE. The
-- migrator grant is technically redundant (BYPASSRLS roles can
-- call anything owned by a superuser), but making it explicit
-- means re-running `db:migrate` as a non-super migrator role
-- also works.
GRANT EXECUTE ON FUNCTION user_is_workspace_member(uuid, uuid) TO blitz_api_app;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION user_is_workspace_member(uuid, uuid) TO blitz_migrator;

--> statement-breakpoint

-- 2. Turn on RLS + FORCE for workspaces.
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- 3. The policy.
--
-- Idempotent: drop first so `pnpm db:migrate` is re-runnable in
-- environments that already applied a prior attempt.
DROP POLICY IF EXISTS workspaces_isolation ON workspaces;

--> statement-breakpoint

CREATE POLICY workspaces_isolation ON workspaces
  FOR ALL
  USING (
    user_is_workspace_member(workspaces.id, app_current_user_id())
    OR workspaces.org_id = app_current_org_id()
  )
  WITH CHECK (
    workspaces.org_id = app_current_org_id()
  );
