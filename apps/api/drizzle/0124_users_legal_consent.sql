-- Migration 0124: our record of sign-up consent to the Terms and Privacy
-- Policy (launch blocker 3, code side).
--
-- legal_accepted_at = when the person ticked Clerk's consent box at
-- sign-up (Clerk's legal_accepted_at); legal_version = the edition of the
-- documents they saw (apps/api/src/lib/legal-consent.ts). Both NULL for
-- every existing user and for any sign-up while the Clerk toggle is off.
--
-- Additive and idempotent: safe to re-run.

ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_accepted_at TIMESTAMPTZ;

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_version TEXT;
