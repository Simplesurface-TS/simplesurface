-- Migration 0144: a workspace invite link (sales release, 26 Nov 2026).
--
-- One live link per workspace. The owner copies it from People, picks the role it grants (Can edit or Can view) and
-- can turn it off. Turning it off sets revoked_at; turning it on again writes a NEW row with a new token, so every
-- earlier link stops working. Opening the link signs the person in (Clerk) and adds them as a member through the
-- same limits as an email invite (setting:collab.max_people, max_domains), under the same workspace row lock
-- (lib/collab/people.ts joinByLink).
--
-- The token is 32 random bytes (base64url). Only its SHA-256 is matched on (token_hash, unique). The owner must be
-- able to copy the link again later, so the token is also kept encrypted with the API's master key (token_enc, the
-- AES-256-GCM blob lib/byok-crypto.ts writes): a read of this table alone opens nothing.
--
-- RLS: only the workspace's owner reads or writes links (app_is_workspace_owner, 0130), as for workspace_invites
-- (0131). The join runs on adminDb (BYPASSRLS): the person joining is not a member yet, and the route finds the link
-- by the hash of the token they hold.
--
-- Additive and online: a new empty table and its indexes. Re-runnable: IF NOT EXISTS everywhere, DROP POLICY IF
-- EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS workspace_invite_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash    char(64) NOT NULL,
  token_enc     jsonb NOT NULL,
  role          varchar(20) NOT NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  CONSTRAINT workspace_invite_links_role_chk CHECK (role IN ('editor', 'viewer'))
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workspace_invite_links_token_uidx
  ON workspace_invite_links (token_hash);

--> statement-breakpoint

-- One live link per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS workspace_invite_links_live_uidx
  ON workspace_invite_links (workspace_id)
  WHERE revoked_at IS NULL;

--> statement-breakpoint

ALTER TABLE workspace_invite_links ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_invite_links FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_invite_links_owner ON workspace_invite_links;

--> statement-breakpoint

CREATE POLICY workspace_invite_links_owner ON workspace_invite_links
  FOR ALL
  USING (app_is_workspace_owner(workspace_id))
  WITH CHECK (app_is_workspace_owner(workspace_id));

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_invite_links TO blitz_app, blitz_api_app;
