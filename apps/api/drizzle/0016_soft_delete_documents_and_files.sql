-- Migration 0016: soft-delete columns on `documents` and `files`.
--
-- Sprint 12.5 (1.2) — the workspaces-panel rebuild ships a Delete
-- action that moves a document or file into a hidden recovery
-- state for 30 days, then a scheduled hard-delete sweep removes
-- it (the sweep itself is filed as Sprint 12.5.X.1; today the
-- recovery state grows unbounded, which is acceptable for the
-- staging window but unacceptable for prod and is the reason
-- 12.5.X.1 is queued not deferred).
--
-- We add `deleted_at TIMESTAMP WITH TIME ZONE` to both tables.
-- NULL means "not deleted"; a non-null value is the wall-clock
-- moment the user (or someone with editor access) issued the
-- DELETE. The API filters every list / get / open endpoint on
-- `WHERE deleted_at IS NULL` so deleted rows can't be served as
-- if they were live. A separate `GET /workspaces/:id/recently-
-- deleted` endpoint lists the rows whose `deleted_at IS NOT NULL
-- AND deleted_at > NOW() - INTERVAL '30 days'`, which is what
-- the recovery panel reads.
--
-- The columns are nullable + indexed:
--   - Nullable so we can backfill existing rows trivially (every
--     existing row gets NULL = "live").
--   - Indexed because every list endpoint will WHERE-clause on
--     `deleted_at IS NULL`. A partial index on the live rows
--     (`WHERE deleted_at IS NULL`) is the right shape — most
--     queries hit the live set, not the deleted set.
--   - A second partial index on the deleted set keeps the
--     "recently deleted" list query cheap.
--
-- Naming: `deleted_at` matches the existing `users.deleted_at`,
-- `organizations.deleted_at`, and `moe_runs.deleted_at` columns
-- from earlier sprints. Same schema convention.

ALTER TABLE documents
  ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE files
  ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE;

-- Live-rows index (partial). `position`/`created_at` ordering on
-- the live set already had implicit support via the table scan,
-- but a deleted_at-aware partial index keeps the list endpoint's
-- query plan stable as the deleted set grows.
CREATE INDEX documents_live_idx
  ON documents (workspace_id, position)
  WHERE deleted_at IS NULL;

CREATE INDEX files_live_idx
  ON files (workspace_id)
  WHERE deleted_at IS NULL;

-- Deleted-rows index (partial). Used by the recovery list query
-- which sorts by `deleted_at DESC` and bounds the window to the
-- last 30 days.
CREATE INDEX documents_deleted_idx
  ON documents (workspace_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX files_deleted_idx
  ON files (workspace_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;
