-- Migration 0103: erased_trial_markers — #24 trial re-farming guard.
--
-- CEO ruling: erasing an account and re-signing-up with the same email
-- must not mint a second free trial. On erasure, `eraseUser` records a
-- SHA-256 hash of the original (pre-tombstone) email here, with a 14-day
-- expiry. `provisionAccount` checks this table before seeding a fresh
-- trial grant; a hit within the window suppresses the initial credits
-- (the account still provisions — it just starts at zero, not 15).
--
-- Deliberately NOT FK'd to `users`: the whole point is to outlive the
-- specific erased row and be checked against a DIFFERENT future signup's
-- email hash. It holds no PII beyond a one-way hash and expires on its
-- own — swept by the existing daily erasure cron (routes/internal/
-- erase-deleted-users.ts), not a new Cloud Scheduler job.
--
-- No RLS grant to the runtime role: written only by `eraseUser` (adminDb,
-- inside the erasure transaction) and read only by `provisionAccount`
-- (adminDb) — same deny-by-default posture as user_login_events (0094)
-- and access_requests (0048).

CREATE TABLE IF NOT EXISTS erased_trial_markers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

--> statement-breakpoint

-- Provisioning's lookup: "is there a live guard for this email hash".
CREATE INDEX IF NOT EXISTS erased_trial_markers_hash_idx
  ON erased_trial_markers (email_hash);

--> statement-breakpoint

-- The sweep's lookup: "everything past its 14-day window".
CREATE INDEX IF NOT EXISTS erased_trial_markers_expires_idx
  ON erased_trial_markers (expires_at);

--> statement-breakpoint

ALTER TABLE erased_trial_markers ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE erased_trial_markers FORCE ROW LEVEL SECURITY;
