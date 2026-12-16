-- Migration 0106: one copy per (share, user) — doc-sharing PR D.
--
-- `POST /public/shares/:token/copy` (routes/public/shares.ts) is a
-- check-then-act idempotency guard: it looks for an existing
-- `workspaces` row with this (created_from_share_id, owner_id) before
-- minting a new one. That closes the common double-click case (the CTA
-- disables in flight), but not genuine concurrency — two tabs, or a
-- client retry, racing the check. The loser of that race would create
-- a second workspace and a second copied GCS object for the same claim.
--
-- This partial unique index expresses the invariant the code already
-- intends: a given user gets at most one workspace attributed to a
-- given share. NULL values (every workspace NOT created via "Make a
-- copy") are excluded by the WHERE clause, so ordinary workspace
-- creation is untouched.
--
-- Backward compatibility: `created_from_share_id` was added by
-- migration 0105 but nothing on origin/main writes it yet — the copy
-- route that populates it ships in this same PR. Every existing row's
-- value is therefore NULL, the partial index excludes NULLs, and this
-- migration affects zero existing rows. Safe against the
-- currently-running release.
--
-- Idempotent: CREATE UNIQUE INDEX IF NOT EXISTS; re-running on a
-- caught-up DB is a no-op.

CREATE UNIQUE INDEX IF NOT EXISTS workspaces_created_from_share_owner_unique
  ON workspaces (created_from_share_id, owner_id)
  WHERE created_from_share_id IS NOT NULL;
