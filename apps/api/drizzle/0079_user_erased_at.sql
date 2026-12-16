-- Migration 0079: users.erased_at — the "personal data has been
-- permanently destroyed" timestamp, distinct from deleted_at.
--
-- Background. Until now `user.deleted` (Clerk webhook) only SOFT-
-- deleted the users row (set deleted_at). Because that is an UPDATE,
-- no foreign-key cascade fired and every byte of the user's content
-- (workspaces, documents, canvas, chats, sources, BYOK API keys,
-- connectors, agents, …) plus their PII (email / name / avatar)
-- survived indefinitely. That left our own privacy
-- policy's "ask for erasure (subject to legal retention)" promise
-- unhonoured and is a DPDP exposure. This column is the schema half
-- of the fix; the erasure engine lives in
-- apps/api/src/lib/erase-user.ts.
--
-- Two-timestamp lifecycle on the users row:
--   deleted_at  — set the instant Clerk fires user.deleted (access
--                 revoked; the account is marked for erasure).
--   erased_at   — set when eraseUser() has finished destroying all
--                 personal data + content and anonymised the row to
--                 a PII-free tombstone. NULL while erasure is still
--                 pending (e.g. a webhook that failed mid-flight).
--
-- Why a second column rather than reusing deleted_at: the daily
-- reconciliation cron (POST /internal/erase-deleted-users) must be
-- able to tell "soft-deleted but NOT yet erased" (webhook never
-- completed — finish the job) from "already erased" (tombstone —
-- skip, do not reprocess every night forever). The predicate is
-- `deleted_at IS NOT NULL AND erased_at IS NULL`. It is also the
-- audit record of WHEN a given account's data was destroyed, which
-- a data-protection authority can ask for.
--
-- Retention decision (Joshua, 2026-06-24): financial + audit records
-- (payments, credit_ledger, credit_accounts, admin_audit_log) are
-- RETAINED in de-identified form — Indian Companies Act / Income Tax
-- record-keeping law requires it now that RazorPay is live, and DPDP
-- carves out legal retention. De-identification is achieved by
-- anonymising the users row in place (see eraseUser), so those
-- legally-mandated rows keep a valid, PII-free FK target rather than
-- being orphaned or deleted.
--
-- RLS posture: `users` is RLS-free (Sprint 7.1) and is written via
-- the BYPASSRLS migrator/admin handle on every path that touches it
-- (webhook, cron, admin). Adding a nullable column changes none of
-- that. No backfill: existing rows (live users and pre-existing
-- soft-deletes alike) get erased_at = NULL, which correctly means
-- "not yet erased" — the reconciliation cron will pick up any
-- already-soft-deleted accounts on its first run and erase them.

ALTER TABLE users
  ADD COLUMN erased_at TIMESTAMPTZ;

--> statement-breakpoint

-- Partial index backing the reconciliation cron's hot predicate
-- (`deleted_at IS NOT NULL AND erased_at IS NULL`). The set of
-- soft-deleted-but-not-yet-erased users is tiny and short-lived
-- (the webhook erases synchronously; this index only matters for
-- the failure-backstop sweep), so a partial index keeps it
-- near-zero-cost while making the daily scan an index-only hit
-- instead of a seq scan over the whole users table.
CREATE INDEX users_pending_erasure_idx
  ON users (deleted_at)
  WHERE deleted_at IS NOT NULL AND erased_at IS NULL;
