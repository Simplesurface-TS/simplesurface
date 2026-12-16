-- Migration 0039: admin_audit_log — append-only paper trail for
-- every platform-admin action.
--
-- Sprint 19 (Admin role for the App Owner) PR 1 — foundation. The
-- `requirePlatformAdmin` preHandler (see apps/api/src/lib/admin/
-- require-platform-admin.ts) writes a row to this table on every
-- successful admin request, in addition to emitting a structured
-- Cloud Logging line. Cloud Logging is the immutable source of
-- truth; this table is the queryable index for the in-app
-- "Audit Log" tab.
--
-- Why a separate table, not a generic events log:
--   - The admin surface needs read-after-write filtering by actor,
--     action, target — all efficient with the indexes below.
--   - Future-sprint Org Admin actions (V4) will share this table
--     (the `actor_role` column reserves the column up front so we
--     don't have to migrate it later).
--
-- Write boundary: the runtime role (`blitz_api_app`, NO BYPASSRLS)
-- has no INSERT policy on this table, so it cannot directly write.
-- All writes happen via `adminDb` (`blitz_migrator`, BYPASSRLS) —
-- the same handle every other admin operation uses. The audit
-- helper is the only intentional writer; the ESLint rule banning
-- `adminDb` outside `routes/admin/**` + `lib/admin/**` (added in
-- this PR) is the static guardrail.
--
-- Read boundary: admins (users.is_admin = true OR users.role =
-- 'admin') can SELECT. Non-admins cannot. Defense-in-depth — the
-- routes that list rows also call `requirePlatformAdmin` first.
--
-- Append-only: there is no UPDATE or DELETE policy. Even adminDb
-- (BYPASSRLS) writes go through this table additively. Cleanup
-- happens in a separate retention sweep (out of scope for PR 1).

CREATE TABLE admin_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who took the action. NOT NULL — every audit row must
  -- attribute to a real users row. FK to users keeps the link
  -- structural (deletes cascade-set-null is intentionally NOT
  -- used; user soft-delete preserves the audit trail).
  actor_user_id UUID NOT NULL REFERENCES users(id),

  -- 'platform' for Platform Owner actions (Sprint 19).
  -- 'org_admin' reserved for V4 Org Admin tier (not yet wired).
  -- 'workspace_owner' reserved for future expansion.
  actor_role TEXT NOT NULL,

  -- Dotted-namespace action key, e.g. 'admin.tenants.list',
  -- 'admin.users.view', 'admin.impersonate.start'. Keeps the
  -- audit-log filter dropdown's option set self-documenting and
  -- gives Cloud Logging a stable query key.
  action TEXT NOT NULL,

  -- The thing the action targeted. NULL for list operations
  -- ('admin.tenants.list' has no single target).
  target_type TEXT,        -- 'org' | 'user' | 'workspace' | 'skill_run' | ...
  target_id TEXT,          -- string because target ids vary (uuid, clerk id, etc.)

  -- Correlation. request_id matches the Fastify req.id which is
  -- echoed back to clients as x-request-id and indexed in Cloud
  -- Logging — gives an analyst one click from the audit row to
  -- the full HTTP trace.
  request_id TEXT,
  ip TEXT,
  user_agent TEXT,

  -- Free-form payload. Stays JSONB so future actions can attach
  -- before/after diffs (PR 2+ writes) without schema churn.
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- Index for "show me my last 100 admin actions" — the default
-- query the audit tab issues.
CREATE INDEX admin_audit_log_actor_created_idx
  ON admin_audit_log (actor_user_id, created_at DESC);

--> statement-breakpoint

-- Index for "show me every action against this target" — the
-- "click on a tenant to see who touched it" query.
CREATE INDEX admin_audit_log_target_idx
  ON admin_audit_log (target_type, target_id, created_at DESC);

--> statement-breakpoint

-- Index for "show me every X action across all admins" — supports
-- the action-type filter in the audit tab.
CREATE INDEX admin_audit_log_action_created_idx
  ON admin_audit_log (action, created_at DESC);

--> statement-breakpoint

-- Enable + FORCE RLS. FORCE prevents table-owner bypass (the
-- migrator owns most tables); only roles that explicitly carry
-- BYPASSRLS skip the policies.
ALTER TABLE admin_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_log FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Admin-only SELECT. The is_admin BOOLEAN (migration 0021) is
-- the canonical signal; the legacy `role = 'admin'` string is
-- the secondary signal kept for parity with `requireAdmin()` in
-- lib/authz.ts.
CREATE POLICY admin_audit_log_admin_read ON admin_audit_log
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = app_current_user_id()
        AND (u.is_admin = true OR u.role = 'admin')
    )
  );

--> statement-breakpoint

-- No INSERT / UPDATE / DELETE policy is created. Under the
-- runtime role (blitz_api_app, no BYPASSRLS), this means:
--   - INSERT  → blocked (no policy → no rows match)
--   - UPDATE  → blocked
--   - DELETE  → blocked
-- The audit helper (lib/admin/audit.ts) uses adminDb (BYPASSRLS)
-- which skips the policy and can INSERT freely. The lack of any
-- write-side policy is intentional — it's the second layer behind
-- the ESLint rule that keeps non-admin code from writing audit
-- rows under false pretenses.
