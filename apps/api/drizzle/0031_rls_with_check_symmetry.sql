-- Migration 0031: RLS WITH CHECK symmetry for personal-tier (no
-- active org) writes.
--
-- Sprint 33. Trigger: Clerk Prod was switched from "Membership
-- required" to "Membership optional" so personal-tier customers can
-- sign in WITHOUT an active org. `app_current_org_id()` then
-- returns NULL for those sessions.
--
-- The two policies installed in migrations 0013 and 0014 admit
-- READS via either workspace membership OR org match, but admit
-- WRITES only via org match:
--
--   workspaces_isolation (0013):
--     USING:      member-of OR org_id = current_org_id
--     WITH CHECK: org_id = current_org_id              ← asymmetric
--
--   moe_runs_isolation (0014):
--     USING:      member-of OR org_id = current_org_id
--     WITH CHECK: org_id = current_org_id              ← asymmetric
--
-- With NULL `app_current_org_id()`, the org branch is unconditionally
-- false (NULL = NULL → NULL → not-true under SQL three-valued logic),
-- so any INSERT / UPDATE / DELETE by a personal-tier user fails with
-- SQLSTATE 42501 "new row violates row-level security policy".
-- Symptom: a CI build —
-- chat-to-skill e2e shoves a moe_runs INSERT through and dies.
--
-- The fix is to mirror USING in WITH CHECK: a member of the
-- workspace can also WRITE, regardless of active-org context. This
-- doesn't widen the trust surface — every member already has read
-- access to the rows in question, and write access flows through
-- workspace_members which itself is RLS-gated under 0012's policy.
-- The "WITH CHECK is strictly tighter than USING" semantic
-- documented in 0013 was an unintentional asymmetry, not a security
-- choice; with personal-tier sessions in scope it's a correctness
-- bug.
--
-- Tables in scope (per Sprint 33 audit):
--   * workspaces — the workspace itself; member-of resolves via
--     `user_is_workspace_member(workspaces.id, ...)`.
--   * moe_runs — workspace-scoped; resolves via
--     `user_is_workspace_member(moe_runs.workspace_id, ...)`.
--
-- Tables explicitly OUT of scope (audit findings):
--   * moe_messages (0014) — USING + WITH CHECK both EXISTS through
--     moe_runs; inherits the fix transitively when moe_runs is
--     corrected.
--   * canvas_states / document_states / files (deprecated) /
--     workspace_members (0011, 0012) — USING + WITH CHECK already
--     symmetric (both branches mirror each other). No change needed.
--   * documents / moe_sources / moe_citations / pdf_extractions /
--     workspace_entities / workspace_sources / workspace_facts /
--     workspace_assumptions / skill_runs / workspace_model_overrides /
--     workspace_persona_forks — membership-only on both sides
--     (no org branch); already symmetric.
--   * canvas_templates (0018) — org-only on both sides (no member
--     concept); different shape, no fix applies.
--   * workspace_folders (0029) — user_id-only on both sides
--     (no member/org concept); different shape, no fix applies.
--
-- Postgres has no ALTER POLICY for the USING / WITH CHECK
-- expressions, so we DROP and CREATE. Same idempotency pattern as
-- 0011/0012/0013/0014.

--> statement-breakpoint

-- workspaces_isolation: mirror USING in WITH CHECK.
DROP POLICY IF EXISTS workspaces_isolation ON workspaces;

--> statement-breakpoint

CREATE POLICY workspaces_isolation ON workspaces
  FOR ALL
  USING (
    user_is_workspace_member(workspaces.id, app_current_user_id())
    OR workspaces.org_id = app_current_org_id()
  )
  WITH CHECK (
    user_is_workspace_member(workspaces.id, app_current_user_id())
    OR workspaces.org_id = app_current_org_id()
  );

--> statement-breakpoint

-- moe_runs_isolation: mirror USING in WITH CHECK.
DROP POLICY IF EXISTS moe_runs_isolation ON moe_runs;

--> statement-breakpoint

CREATE POLICY moe_runs_isolation ON moe_runs
  FOR ALL
  USING (
    user_is_workspace_member(moe_runs.workspace_id, app_current_user_id())
    OR moe_runs.workspace_id IN (
      SELECT w.id FROM workspaces w WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    user_is_workspace_member(moe_runs.workspace_id, app_current_user_id())
    OR moe_runs.workspace_id IN (
      SELECT w.id FROM workspaces w WHERE w.org_id = app_current_org_id()
    )
  );
