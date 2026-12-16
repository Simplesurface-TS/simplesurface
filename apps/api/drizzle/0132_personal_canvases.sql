-- Migration 0132: one canvas per person, and the workspace's shared blocks (K4, collaboration; approved by the lead,
-- 29 Oct).
--
-- 1. canvas_states gets one row per person: user_id joins the key, (workspace_id, user_id). Every existing row is
--    the workspace's one canvas and goes to the workspace's owner: the member with role 'owner' (earliest joined if
--    ever more than one), else workspaces.owner_id (NOT NULL, so every row resolves). A member reads and writes their
--    own row only. The GET/PUT routes key on the caller; version, tombstones and the 409 path are unchanged.
--    `shared_placements` is where each shared block you pulled sits on YOUR canvas:
--    [{ id, x, y, w, h, hidden, sharedAt }]. Only the pull / remove / placement routes write it, and they never bump
--    `version`, so the canvas autosave and a pull never conflict.
--
-- 2. canvas_shared_blocks holds every block shared in the workspace: its content (the CanvasBlock json, written by the
--    author), version (bumped on every content edit), and the drawn connections whose both ends were shared with it
--    (`links`). Unshare is soft (`unshared_at`, `unshared_by`): the author keeps their own block in their own canvas.
--    A note on a shared block is a note-kind row authored by whoever wrote it, with `block.noteOn` = the block it is
--    about.
--    Rules (the routes check the same, these make them true at the database):
--      SELECT  any member of the workspace.
--      INSERT  the author is the caller; an owner or editor shares any block, a viewer only a note.
--      UPDATE  the author changes their own row (edit, unshare, share again); the owner may only unshare
--              anyone's (WITH CHECK: the row ends unshared). A trigger pins workspace_id, block_id and author_id, and
--              refuses a content change (block, links, version) by anyone but the author.
--      DELETE  notes only: the note's author, the author of the block it is about, or the owner.
--
-- Online and additive, one transaction: two new columns (user_id backfilled from a small table), the key swap, one new
-- table. Re-runnable: IF NOT EXISTS / guarded DO blocks / DROP POLICY IF EXISTS before CREATE POLICY.

ALTER TABLE canvas_states ADD COLUMN IF NOT EXISTS user_id uuid;

--> statement-breakpoint

ALTER TABLE canvas_states ADD COLUMN IF NOT EXISTS shared_placements jsonb NOT NULL DEFAULT '[]'::jsonb;

--> statement-breakpoint

UPDATE canvas_states cs
SET user_id = COALESCE(
  (
    SELECT wm.user_id FROM workspace_members wm
    WHERE wm.workspace_id = cs.workspace_id AND wm.role = 'owner'
    ORDER BY wm.joined_at ASC, wm.user_id ASC
    LIMIT 1
  ),
  (SELECT w.owner_id FROM workspaces w WHERE w.id = cs.workspace_id)
)
WHERE cs.user_id IS NULL;

--> statement-breakpoint

ALTER TABLE canvas_states ALTER COLUMN user_id SET NOT NULL;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'canvas_states_user_id_users_id_fk' AND conrelid = 'canvas_states'::regclass
  ) THEN
    ALTER TABLE canvas_states
      ADD CONSTRAINT canvas_states_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
  END IF;
END
$$;

--> statement-breakpoint

DO $$
BEGIN
  -- Swap the key only while it is still the old one-column key.
  IF (
    SELECT count(*) FROM pg_constraint c
    JOIN unnest(c.conkey) AS k(attnum) ON true
    WHERE c.conrelid = 'canvas_states'::regclass AND c.contype = 'p'
  ) = 1 THEN
    ALTER TABLE canvas_states DROP CONSTRAINT canvas_states_pkey;
    ALTER TABLE canvas_states ADD CONSTRAINT canvas_states_pkey PRIMARY KEY (workspace_id, user_id);
  END IF;
END
$$;

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_states_isolation ON canvas_states;

--> statement-breakpoint

CREATE POLICY canvas_states_isolation ON canvas_states
  USING (
    canvas_states.user_id = app_current_user_id()
    AND user_is_workspace_member(canvas_states.workspace_id, app_current_user_id())
  )
  WITH CHECK (
    canvas_states.user_id = app_current_user_id()
    AND user_is_workspace_member(canvas_states.workspace_id, app_current_user_id())
  );

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS canvas_shared_blocks (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  block_id      text NOT NULL,
  author_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  block         jsonb NOT NULL,
  links         jsonb NOT NULL DEFAULT '[]'::jsonb,
  version       integer NOT NULL DEFAULT 1,
  shared_at     timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  unshared_at   timestamptz,
  unshared_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT canvas_shared_blocks_pkey PRIMARY KEY (workspace_id, block_id)
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS canvas_shared_blocks_live_idx
  ON canvas_shared_blocks (workspace_id, shared_at DESC)
  WHERE unshared_at IS NULL;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_shared_block_author(_workspace_id uuid, _block_id text) RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  -- Who wrote a shared block, for a workspace the caller is a member of (the note DELETE rule reads it; a policy
  -- cannot read its own table without recursing). NULL for anyone else.
  SELECT sb.author_id FROM canvas_shared_blocks sb
  WHERE sb.workspace_id = _workspace_id AND sb.block_id = _block_id
    AND user_is_workspace_member(_workspace_id, app_current_user_id())
  LIMIT 1;
$$;

--> statement-breakpoint

REVOKE ALL ON FUNCTION app_shared_block_author(uuid, text) FROM PUBLIC;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_shared_block_author(uuid, text) TO blitz_api_app, blitz_migrator;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION canvas_shared_blocks_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.block_id IS DISTINCT FROM OLD.block_id
    OR NEW.author_id IS DISTINCT FROM OLD.author_id THEN
    RAISE EXCEPTION 'a shared block keeps its workspace, id and author' USING ERRCODE = '42501';
  END IF;
  -- Only the author changes what it says. (No caller set: the migrator or an admin job.)
  IF app_current_user_id() IS NOT NULL
    AND app_current_user_id() IS DISTINCT FROM OLD.author_id
    AND (
      NEW.block IS DISTINCT FROM OLD.block
      OR NEW.links IS DISTINCT FROM OLD.links
      OR NEW.version IS DISTINCT FROM OLD.version
      OR NEW.shared_at IS DISTINCT FROM OLD.shared_at
    ) THEN
    RAISE EXCEPTION 'only the author changes a shared block' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

--> statement-breakpoint

DROP TRIGGER IF EXISTS canvas_shared_blocks_guard ON canvas_shared_blocks;

--> statement-breakpoint

CREATE TRIGGER canvas_shared_blocks_guard
  BEFORE UPDATE ON canvas_shared_blocks
  FOR EACH ROW EXECUTE FUNCTION canvas_shared_blocks_guard();

--> statement-breakpoint

ALTER TABLE canvas_shared_blocks ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE canvas_shared_blocks FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_shared_blocks_read ON canvas_shared_blocks;

--> statement-breakpoint

CREATE POLICY canvas_shared_blocks_read ON canvas_shared_blocks
  FOR SELECT
  USING (user_is_workspace_member(canvas_shared_blocks.workspace_id, app_current_user_id()));

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_shared_blocks_share ON canvas_shared_blocks;

--> statement-breakpoint

CREATE POLICY canvas_shared_blocks_share ON canvas_shared_blocks
  FOR INSERT
  WITH CHECK (
    canvas_shared_blocks.author_id = app_current_user_id()
    AND (
      app_current_workspace_role(canvas_shared_blocks.workspace_id) IN ('owner', 'editor')
      OR (
        app_current_workspace_role(canvas_shared_blocks.workspace_id) = 'viewer'
        AND canvas_shared_blocks.block -> 'data' ->> 'type' = 'note'
        AND canvas_shared_blocks.block ? 'noteOn'
      )
    )
  );

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_shared_blocks_change ON canvas_shared_blocks;

--> statement-breakpoint

CREATE POLICY canvas_shared_blocks_change ON canvas_shared_blocks
  FOR UPDATE
  USING (user_is_workspace_member(canvas_shared_blocks.workspace_id, app_current_user_id()))
  WITH CHECK (
    (
      canvas_shared_blocks.author_id = app_current_user_id()
      AND (
        app_current_workspace_role(canvas_shared_blocks.workspace_id) IN ('owner', 'editor')
        OR (
          app_current_workspace_role(canvas_shared_blocks.workspace_id) = 'viewer'
          AND canvas_shared_blocks.block -> 'data' ->> 'type' = 'note'
        )
      )
    )
    OR (
      app_is_workspace_owner(canvas_shared_blocks.workspace_id)
      AND canvas_shared_blocks.unshared_at IS NOT NULL
    )
  );

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_shared_blocks_remove_note ON canvas_shared_blocks;

--> statement-breakpoint

CREATE POLICY canvas_shared_blocks_remove_note ON canvas_shared_blocks
  FOR DELETE
  USING (
    canvas_shared_blocks.block -> 'data' ->> 'type' = 'note'
    AND user_is_workspace_member(canvas_shared_blocks.workspace_id, app_current_user_id())
    AND (
      canvas_shared_blocks.author_id = app_current_user_id()
      OR app_is_workspace_owner(canvas_shared_blocks.workspace_id)
      OR app_shared_block_author(
        canvas_shared_blocks.workspace_id,
        canvas_shared_blocks.block ->> 'noteOn'
      ) = app_current_user_id()
    )
  );

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON canvas_shared_blocks TO blitz_app, blitz_api_app;
