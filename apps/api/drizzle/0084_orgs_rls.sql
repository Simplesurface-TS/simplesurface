-- Migration 0084: RLS wall on `orgs` (repo review 2026-07-02, finding S1).
--
-- `orgs` was the last tenant-identity table with no row-level
-- security: any query on the runtime role (`blitz_api_app`) could
-- read every org row. No live route does that with a client-supplied
-- id today (org resolution comes from the verified Clerk JWT), but it
-- left cross-tenant exposure one forgotten app-level check away —
-- the concrete path the review flagged for turning a future IDOR
-- slip into a real leak.
--
-- Companion code change (same PR): the two pre-session paths that
-- legitimately touch `orgs` WITHOUT an RLS user context — the
-- login/first-request lazy upsert (plugins/clerk-auth.ts
-- resolveActiveOrgId) and the Clerk `organization.*` webhook sync
-- (routes/webhooks/clerk.ts) — now run on `adminDb` (blitz_migrator,
-- BYPASSRLS). Without that move this policy would break login and
-- org sync outright; with it, nothing on the runtime role writes
-- `orgs` at all.
--
-- Policy shape (SELECT-only, fail-closed):
--   - a session can read the org its verified JWT marked active
--     (`app_current_org_id()`), which also covers freshly created
--     orgs that own no workspaces yet; and
--   - a session can read any org that owns a workspace the user is
--     a member of — covers personal orgs, team orgs, and billing
--     lookups keyed through membership.
--   - No INSERT/UPDATE/DELETE policy: runtime-role writes are
--     denied wholesale. All writers (lazy upsert, webhook sync,
--     erase-user, admin surface, seeders) hold BYPASSRLS.
--
-- FORCE matches the 0012 posture: the policy applies even to a
-- table-owner session, so role drift can't silently punch through.

ALTER TABLE orgs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE orgs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS orgs_isolation ON orgs;

--> statement-breakpoint

CREATE POLICY orgs_isolation ON orgs
  FOR SELECT
  USING (
    id = app_current_org_id()
    OR id IN (
      SELECT w.org_id
      FROM workspaces w
      JOIN workspace_members wm ON wm.workspace_id = w.id
      WHERE wm.user_id = app_current_user_id()
    )
  );
