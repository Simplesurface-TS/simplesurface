-- Migration 0040: admin_impersonation_sessions — Sprint 19 PR 3.
--
-- One row per impersonation event. An "impersonation event" is a
-- Platform Owner asking the system to render data AS another user
-- so they can debug a customer-facing complaint. Sprint 19 ships
-- the READ-ONLY half of this surface — any write attempt under an
-- active impersonation is rejected by the API. Action-taking
-- impersonation is deferred to Sprint 22+ (gated by WebAuthn
-- re-prompts; out of scope for v1).
--
-- Schema rationale:
--   - `impersonator_user_id` AND `target_user_id` are both FKed to
--     users(id). NOT NULL because every session must attribute to a
--     real admin + a real target — an orphan row would corrupt the
--     audit picture (was X actually impersonating, or did someone
--     edit the row?).
--   - `token` is the raw bearer the frontend stores + echoes back
--     in the `x-impersonate-token` header. UNIQUE so brute-force
--     attempts can't collide. 64 chars (32 random bytes hex) is
--     enough entropy that an attacker can't realistically guess
--     one; the 15-minute TTL bounds the exposure even if it leaks.
--     Storing the raw token (vs a hash) is deliberate: lookup
--     happens on every authenticated request, so a hash compute
--     per request is wasted CPU when the table is admin-only
--     append-and-look-up-by-PK. If we ever expose tokens in a
--     non-admin surface, hash at that point.
--   - `expires_at` (NOT NULL) enforces the 15-minute cap as a
--     database constraint, not just app logic. The check at use
--     time is `stopped_at IS NULL AND expires_at > NOW()` — both
--     halves indexable.
--   - `stopped_at` (NULL = active) so an admin can explicitly end
--     a session before the 15-minute window — and the indexed
--     "active session for this impersonator" query stays cheap.
--   - `start_audit_id` FKs admin_audit_log so an analyst clicking
--     "view audit row" on a session jumps straight to the audit
--     row (which has request_id → Cloud Logging trace).
--
-- Write boundary: same shape as admin_audit_log (migration 0039) —
-- no INSERT/UPDATE/DELETE policy under the runtime role. Writes
-- only happen via `adminDb` (BYPASSRLS), from the impersonation
-- routes and the auth plugin's auto-expire path. The ESLint
-- allowlist (eslint.config.mjs Sprint 19 PR 1 block) admits
-- `routes/admin/**` and `plugins/clerk-auth.ts` — the latter
-- because the plugin needs to look up an impersonation token to
-- decide who the request's authUser becomes.
--
-- Read boundary: admin-only SELECT. The auth plugin needs to
-- look up by token on every authenticated request, so the plugin
-- uses `adminDb` (BYPASSRLS) for that lookup — the lookup happens
-- BEFORE we know the caller's identity, so the policy can't
-- attribute the caller.

CREATE TABLE admin_impersonation_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  impersonator_user_id UUID NOT NULL REFERENCES users(id),
  target_user_id       UUID NOT NULL REFERENCES users(id),

  -- 64-char hex token. The frontend stores this in sessionStorage
  -- and echoes it in the x-impersonate-token header.
  token TEXT NOT NULL UNIQUE,

  started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  stopped_at  TIMESTAMPTZ,

  -- The audit row written on start. Lets the admin UI jump
  -- straight from a session to its audit row.
  start_audit_id UUID REFERENCES admin_audit_log(id),

  -- Forensics. Set on insert from request.headers + request.ip.
  ip          TEXT,
  user_agent  TEXT
);

--> statement-breakpoint

-- "Find this caller's active session" — the auth plugin's hottest
-- lookup. Filtered to active sessions only via the partial index.
CREATE UNIQUE INDEX admin_impersonation_sessions_token_active_idx
  ON admin_impersonation_sessions (token)
  WHERE stopped_at IS NULL;

--> statement-breakpoint

-- "List recent sessions by impersonator" — the admin self-view
-- (GET /admin/impersonate/current uses the descending most-recent).
CREATE INDEX admin_impersonation_sessions_impersonator_idx
  ON admin_impersonation_sessions (impersonator_user_id, started_at DESC);

--> statement-breakpoint

-- "List recent sessions targeting this user" — the user-detail
-- drill-in surfaces this so an admin can see "who's been viewing
-- my account".
CREATE INDEX admin_impersonation_sessions_target_idx
  ON admin_impersonation_sessions (target_user_id, started_at DESC);

--> statement-breakpoint

-- Enable + FORCE RLS, same as admin_audit_log.
ALTER TABLE admin_impersonation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_impersonation_sessions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Admin-only SELECT. Same predicate shape as admin_audit_log so
-- both surfaces share one policy author's mental model.
CREATE POLICY admin_impersonation_sessions_admin_read
  ON admin_impersonation_sessions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = app_current_user_id()
        AND (u.is_admin = true OR u.role = 'admin')
    )
  );

--> statement-breakpoint

-- No INSERT / UPDATE / DELETE policy. Under the runtime role
-- (blitz_api_app, no BYPASSRLS):
--   - INSERT  → blocked (no policy)
--   - UPDATE  → 0 rows affected (no policy → USING never matches)
--   - DELETE  → 0 rows affected
-- All writes go through `adminDb` from the impersonation routes.
