-- Migration 0131: people in a workspace (K3, collaboration; approved by the lead, 29 Oct).
--
-- workspace_invites holds a place for someone the owner added by email who has no account yet. The place counts toward
-- the workspace's limits (setting:collab.max_people, max_domains) from the moment it is added, for 30 days
-- (expires_at). It is claimed by the person whose Clerk verified primary email equals `email`, when they next load
-- their workspace list or on Clerk's user.created webhook (lib/collab/people.ts); claiming writes their
-- workspace_members row and sets claimed_at. The owner cancels it by setting cancelled_at. Expired or cancelled
-- invites never claim. Rows are kept after claim / cancel / expiry (the partial unique index covers open ones only).
--
-- RLS: only the workspace's owner reads or writes invites (app_is_workspace_owner, 0130). Nobody else, not even a
-- member: the invitee's own address is the owner's to know. The claim and the Clerk webhook run on adminDb (BYPASSRLS)
-- because the person claiming is not yet a member of anything, and their claim is checked in code against the
-- verified email.
--
-- workspace_members.pays_from_workspace is the owner's pay switch for each person: on (the default, as the owner
-- adds a colleague), their Moe asks are paid from the workspace's funding; off, from their own balance. K3 stores
-- and shows it; K6 makes it pay. Existing rows get true, which changes nothing until K6 reads it.
--
-- Additive and online: a new table, a new column with a constant default (no table rewrite on PG 11+), indexes on
-- the new empty table. Re-runnable: IF NOT EXISTS everywhere, DROP POLICY IF EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS workspace_invites (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email                varchar(255) NOT NULL,
  role                 varchar(20) NOT NULL,
  pays_from_workspace  boolean NOT NULL DEFAULT true,
  invited_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,
  claimed_at           timestamptz,
  cancelled_at         timestamptz,
  CONSTRAINT workspace_invites_email_lower_chk CHECK (email = lower(email)),
  CONSTRAINT workspace_invites_role_chk CHECK (role IN ('editor', 'viewer'))
);

--> statement-breakpoint

-- One open place per address per workspace (invited twice → one place). An expired open row is cancelled by the
-- add route before a new one is written, so it never blocks a fresh invite.
CREATE UNIQUE INDEX IF NOT EXISTS workspace_invites_open_uidx
  ON workspace_invites (workspace_id, email)
  WHERE claimed_at IS NULL AND cancelled_at IS NULL;

--> statement-breakpoint

-- The claim's lookup on every workspace-list load: open invites for one address.
CREATE INDEX IF NOT EXISTS workspace_invites_open_email_idx
  ON workspace_invites (email)
  WHERE claimed_at IS NULL AND cancelled_at IS NULL;

--> statement-breakpoint

ALTER TABLE workspace_invites ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_invites FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_invites_owner ON workspace_invites;

--> statement-breakpoint

CREATE POLICY workspace_invites_owner ON workspace_invites
  FOR ALL
  USING (app_is_workspace_owner(workspace_id))
  WITH CHECK (app_is_workspace_owner(workspace_id));

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_invites TO blitz_app, blitz_api_app;

--> statement-breakpoint

ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS pays_from_workspace boolean NOT NULL DEFAULT true;
