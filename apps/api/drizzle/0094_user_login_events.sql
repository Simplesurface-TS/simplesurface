-- Migration 0094: user_login_events — honest login/activity signal for
-- the admin Users health view (Sprint 4 / item C).
--
-- Today's admin "Last active" column (routes/admin/users.ts) is a proxy
-- off moe_runs.started_at — real activity, but not a LOGIN signal, and
-- silent about what it actually measures. There is no session/login
-- table anywhere in the schema and Clerk's own webhook handler
-- (routes/webhooks/clerk.ts) does not yet subscribe to session events.
--
-- This table is written by a NEW `session.created` case in that same
-- webhook handler — one row per Clerk session start. It only starts
-- filling from the moment BOTH (a) this migration deploys AND (b) the
-- Clerk dashboard is configured to send `session.created` events (an
-- ops action outside this repo, same deploy-ahead-of-config posture as
-- RAZORPAY_WEBHOOK_SECRET). Until then the table stays empty and the
-- admin UI must show "awaiting data" honestly rather than a fake zero
-- (see admin/user-health.ts's `loginEventsAvailable` flag) — there is
-- deliberately NO backfill of historical logins; that data was never
-- captured and cannot be reconstructed.
--
-- No RLS: this is an admin-only, deny-by-default table in the same
-- posture as `access_requests` (migration 0048) — written only by the
-- (unauthenticated, signature-verified) Clerk webhook via adminDb, read
-- only by admin routes via adminDb. The runtime role gets NO grant.

CREATE TABLE IF NOT EXISTS user_login_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Clerk's session id — idempotency key so a webhook retry doesn't
  -- double-count the same login.
  clerk_session_id  TEXT,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS user_login_events_user_occurred_idx
  ON user_login_events (user_id, occurred_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS user_login_events_occurred_idx
  ON user_login_events (occurred_at DESC);

--> statement-breakpoint

-- Plain (non-partial) unique index: Postgres treats every NULL as
-- distinct under a standard UNIQUE index, so this already permits
-- unlimited NULL clerk_session_id rows while still deduping real
-- session ids on webhook retry — no WHERE predicate needed, which
-- keeps the drizzle onConflictDoNothing target unambiguous.
CREATE UNIQUE INDEX IF NOT EXISTS user_login_events_session_uidx
  ON user_login_events (clerk_session_id);

--> statement-breakpoint

-- Deny-by-default: no GRANT to blitz_api_app. Only adminDb (blitz_migrator,
-- BYPASSRLS) reads/writes this table, matching access_requests (0048).
ALTER TABLE user_login_events ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE user_login_events FORCE ROW LEVEL SECURITY;
