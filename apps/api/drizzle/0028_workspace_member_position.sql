-- Migration 0028: per-user workspace ordering for the dnd-kit sidebar.
--
-- Sprint 17.4.1 deliverable. Adds `workspace_members.position` so
-- each user has their own sort order over the workspaces they're a
-- member of. The dnd-kit sidebar (Sprint 17.4) reorders by writing
-- new positions for the dragging user only — never touches other
-- members' rows.
--
-- # Why on workspace_members, not on workspaces
--
-- Position is a per-USER concern: user A's preferred order over the
-- 12 workspaces they share with user B should not affect user B's
-- order. Adding `position` to `workspaces` would be a global ordering
-- shared across every member, which is wrong both semantically (each
-- analyst orders for themselves) and practically (concurrent reorders
-- by different users would race).
--
-- The `workspace_members` table already has the right grain
-- (workspace_id, user_id) — adding `position` here gives each
-- (workspace, user) pair its own sort key. The listUserWorkspaces
-- join already filters by user_id, so adding ORDER BY position is
-- a one-line query change.
--
-- # Backfill
--
-- Existing rows get sequential positions per user, ordered by
-- joined_at ASC (preserves the implicit "earliest joined first"
-- order analysts have today — no surprise reshuffling on first
-- post-migration page load). ROW_NUMBER OVER (PARTITION BY user_id
-- ORDER BY joined_at) - 1 starts each user's sequence at 0.
--
-- # Idempotency (Sprint 14 B1 replay discipline)
--
-- ALTER TABLE ADD COLUMN IF NOT EXISTS guards re-add. The backfill
-- UPDATE is idempotent only on its first run because subsequent
-- runs would re-rank the same rows; we guard with a NOT EXISTS
-- check that confirms at least one row still has the default 0
-- AND another row has 0 in the same partition (i.e., backfill not
-- yet applied). Empty tables are no-ops.

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0;

--> statement-breakpoint

-- Lookup index for the listUserWorkspaces ORDER BY. The (user_id,
-- position) composite gives the planner a sorted scan starting
-- from the user_id filter, which is the only call shape today.
CREATE INDEX IF NOT EXISTS workspace_members_user_position
  ON workspace_members (user_id, position);

--> statement-breakpoint

-- Backfill: assign each user's existing memberships sequential
-- positions ordered by joined_at. Guarded so a re-run doesn't
-- re-rank rows the application has since written through.
DO $$
DECLARE
  needs_backfill boolean;
BEGIN
  -- "needs backfill" = at least one user has 2+ memberships AND
  -- all their positions are still the default 0 (i.e. the app
  -- hasn't written real positions yet for that user).
  SELECT EXISTS (
    SELECT 1
    FROM workspace_members
    GROUP BY user_id
    HAVING COUNT(*) > 1
       AND COUNT(DISTINCT position) = 1
       AND MIN(position) = 0
  ) INTO needs_backfill;

  IF needs_backfill THEN
    WITH ranked AS (
      SELECT workspace_id, user_id,
             ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY joined_at, workspace_id) - 1 AS new_position
      FROM workspace_members
    )
    UPDATE workspace_members wm
    SET position = r.new_position
    FROM ranked r
    WHERE wm.workspace_id = r.workspace_id
      AND wm.user_id = r.user_id;
  END IF;
END
$$;
