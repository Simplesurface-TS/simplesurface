-- Migration 0149: a workspace's own looks, read from its templates (Looks, S7 "your template becomes a look", 25 Nov 2026).
--
-- A person uploads their .pptx/.potx template to a workspace; POST /workspaces/:id/looks/from-template reads its look
-- (template-reader/template-to-look.ts: colours, fonts, title size and capitals, cover ground, the master's logo) into a
-- look record (packages/shared SlideLookSchema) kept here. Its id is `ws-<uuid>`: looks.ts lookRecord resolves it for
-- the current workspace only, and offeredLooks lists the workspace's looks first, under "Your templates".
--
-- Numbered 0149: 0148 is stream S4's (workspaces.default_look), landing in parallel.
--
-- `record` is the look as SlideLookSchema parses it; `logo` the master's picture, re-encoded (a data: URI, capped by the
-- route at 200 KB), or null; `source_document_id` the template file it was read from (SET NULL: deleting the file keeps
-- the look). Deleting a look never changes a deck made in it: the deck keeps the look record it was made with.
--
-- RLS: a member of the workspace reads its looks (user_is_workspace_member); writes go through the route, which
-- checks the role (editor or owner) first, under the same member policy. Additive and online: a new empty table.
-- Re-runnable: IF NOT EXISTS everywhere, DROP POLICY IF EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS workspace_looks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name                varchar(60) NOT NULL,
  record              jsonb NOT NULL,
  logo                text,
  source_document_id  uuid REFERENCES documents(id) ON DELETE SET NULL,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_looks_workspace_idx ON workspace_looks (workspace_id, created_at DESC);

--> statement-breakpoint

ALTER TABLE workspace_looks ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_looks FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS workspace_looks_member ON workspace_looks;

--> statement-breakpoint

CREATE POLICY workspace_looks_member ON workspace_looks
  FOR ALL
  USING (user_is_workspace_member(workspace_id, app_current_user_id()))
  WITH CHECK (user_is_workspace_member(workspace_id, app_current_user_id()));

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_looks TO blitz_app, blitz_api_app;
