-- Migration 0022: partial index supporting the hard-delete sweep.
--
-- Sprint 13 (E1).
--
-- The sweep cron (E3) runs daily and selects:
--   SELECT id FROM documents
--    WHERE deleted_at IS NOT NULL
--      AND deleted_at < NOW() - INTERVAL 'N days';
--
-- A partial index on (deleted_at) WHERE deleted_at IS NOT NULL
-- keeps that scan O(deleted-set-size) instead of O(table). The
-- existing `documents_deleted_idx` (migration 0016) was on
-- (workspace_id, deleted_at DESC) and tuned for the per-workspace
-- "recently deleted" recovery panel — different access pattern.
-- This new index is GLOBAL across workspaces because the sweep
-- doesn't filter by workspace_id; it just scans the full
-- soft-deleted set looking for old rows.
--
-- IF NOT EXISTS so the migration replay (Sprint 13 D2) on a fresh
-- DB doesn't trip on a re-application of an idempotent index.

CREATE INDEX IF NOT EXISTS documents_deleted_at_global_idx
  ON documents (deleted_at)
  WHERE deleted_at IS NOT NULL;
