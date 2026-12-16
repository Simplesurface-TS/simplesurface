-- Sprint 3 (G-1) — archive workspace.
--
-- Today a workspace only ever hard-deletes (DELETE /workspaces/:id,
-- owner-only). This adds a reversible "archived" state: archived
-- workspaces drop out of the default GET /workspaces list (and the
-- sidebar tree + dashboard cards that source from it) but remain
-- fully intact in the DB and reachable via an explicit
-- ?status=archived query / dashboard "Archived" filter.
--
-- Default 'active' so every existing row (and every future INSERT
-- that doesn't specify it) keeps today's behavior unchanged.
--
-- Idempotency (replay discipline): ADD COLUMN IF NOT EXISTS; the CHECK is
-- added guarded via a pg_constraint lookup (same idiom as 0065).

ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS status varchar(20) NOT NULL DEFAULT 'active';

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_status_check'
  ) THEN
    ALTER TABLE workspaces
      ADD CONSTRAINT workspaces_status_check CHECK (status IN ('active', 'archived'));
  END IF;
END
$$;

--> statement-breakpoint

-- GET /workspaces filters on status by default; index keeps that
-- filter (and the archived-tab query) cheap as the table grows.
CREATE INDEX IF NOT EXISTS workspaces_status_idx ON workspaces (status);
