-- Migration 0138: when each member last read the workspace's Team thread (Team in the top bar, 12 Nov).
--
-- The top bar's Team button counts the lines other people wrote since I last opened Team in this workspace. That
-- moment is per person, per workspace: a column on my workspace_members row, which I may already update myself
-- (migration 0130's workspace_members_update: my own row, my role unchanged). No new policy or grant.
--
-- It holds the created_at of the last line I have read (copied in SQL, so microseconds survive) and only ever moves
-- forward. NULL: never opened, so every line by someone else counts. Members who exist today start as read now, so
-- the lines written before this release don't all arrive at once as new.
--
-- Additive and online: a nullable column without a default (no table rewrite), then one backfill of today's rows.
-- Re-runnable.
ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS team_read_at timestamptz;

--> statement-breakpoint

UPDATE workspace_members SET team_read_at = now() WHERE team_read_at IS NULL;
