-- Migration 0029: per-user workspace folders for the dnd-kit sidebar.
--
-- Sprint 17.4.2 deliverable. Adds two things on top of 17.4.1's
-- per-user position model:
--
--   1. `workspace_folders` — per-user folders that group workspaces
--      in the sidebar. Per-user grain (user_id FK) so each analyst
--      organizes their own view; folders are NOT shared across
--      members of the same workspaces.
--
--   2. `workspace_members.folder_id` — nullable FK to a folder.
--      NULL means "loose at top level" (no folder); a uuid means
--      "nested inside this folder". The position column from 0028
--      now means "position within the parent context" — within the
--      folder when folder_id is set, within the top-level loose
--      workspaces when folder_id is null.
--
-- Per Joshua call: 1-LEVEL nesting only (Option B). Folders contain
-- workspaces, not other folders. We enforce this by NOT adding a
-- parent_folder_id column — the only nesting is folder → workspace.
-- A future sprint that wanted N-level folders would add parent_folder_id
-- and a CHECK to prevent cycles; out of scope today.
--
-- # Position semantics after 0029
--
-- Top-level ordered list = folders (sorted by folders.position) THEN
-- loose workspaces (sorted by workspace_members.position WHERE
-- folder_id IS NULL). Folders always render above loose workspaces
-- — separate ordered spaces, simpler than a mixed heterogeneous list.
--
-- Within a folder = workspaces (sorted by workspace_members.position
-- WHERE folder_id = $folder_id).
--
-- The dnd-kit reorder route (POST /workspaces/reorder, extended in
-- 17.4.2) accepts an optional `folderId` to scope the position
-- assignment. POST /folders/reorder handles folder ordering.
--
-- # RLS posture
--
-- workspace_folders forces RLS, policy = user_id = app_current_user_id().
-- The `folder_id` column on workspace_members is gated by the existing
-- workspace_members RLS — the user can only see their own
-- (workspace_id, user_id) rows, so the folder_id they see is theirs.
--
-- # Idempotency
--
-- ALTER TABLE ... ADD COLUMN IF NOT EXISTS, CREATE TABLE IF NOT
-- EXISTS, CREATE POLICY guarded by pg_policies lookup. Re-run safe.

-- ────────────────────────────────────────────────────────────────
-- workspace_folders — per-user folder buckets
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_folders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        varchar(255) NOT NULL,
  -- Sort order amongst folders for this user (top-level).
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- Lookup index for the listUserFolders query: filter by user_id,
-- order by position ASC. Composite covers both in one scan.
CREATE INDEX IF NOT EXISTS workspace_folders_user_position
  ON workspace_folders (user_id, position);

--> statement-breakpoint

-- Folder name length gate. 1..255 matches workspaces.name. Empty
-- names rejected at DB layer; UI also blocks empty submit.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_folders_name_len'
  ) THEN
    ALTER TABLE workspace_folders
      ADD CONSTRAINT workspace_folders_name_len
        CHECK (length(trim(name)) BETWEEN 1 AND 255);
  END IF;
END
$$;

--> statement-breakpoint

ALTER TABLE workspace_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_folders FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'workspace_folders'
      AND policyname = 'workspace_folders_owner_access'
  ) THEN
    CREATE POLICY workspace_folders_owner_access
      ON workspace_folders
      USING (user_id = app_current_user_id())
      WITH CHECK (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_folders TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- workspace_members.folder_id — folder assignment per (workspace, user)
-- ────────────────────────────────────────────────────────────────

ALTER TABLE workspace_members
  ADD COLUMN IF NOT EXISTS folder_id uuid REFERENCES workspace_folders(id) ON DELETE SET NULL;

--> statement-breakpoint

-- Lookup index: folder body listing (workspaces inside one folder
-- for a user), ordered by position. The (user_id, folder_id, position)
-- composite covers the full ORDER BY; existing
-- workspace_members_user_position index from 0028 covers the loose
-- top-level case (folder_id IS NULL) — Postgres can use it with a
-- WHERE folder_id IS NULL filter, no separate index needed.
CREATE INDEX IF NOT EXISTS workspace_members_user_folder_position
  ON workspace_members (user_id, folder_id, position);
