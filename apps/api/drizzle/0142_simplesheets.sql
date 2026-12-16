-- Migration 0142: simplesheets, phase 1 (study 17 Nov 2026; approved by the lead, 17 Nov). A simplesheet is a real
-- .xlsx: its documents row stays format 'xlsx', so it opens in the in-app editor, downloads for Excel, and keeps its
-- versions and check-out as every Office file does (file_versions, item_leases). This table only marks which xlsx
-- documents are simplesheets: the models Moe built, which carry their Sources and Ties sheets and which Moe's sheet tools
-- may change (one row per document; none for an upload).
--
-- RLS: a member of the workspace reads it. Writes go only through the server, on the privileged handle after the
-- route's own role check: INSERT, UPDATE and DELETE are revoked from the runtime roles (as item_leases, 0134).
--
-- Additive and online: one new empty table, its index and policy. Re-runnable: IF NOT EXISTS everywhere, DROP POLICY IF
-- EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS simplesheets (
  document_id   uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS simplesheets_workspace_idx ON simplesheets (workspace_id);

--> statement-breakpoint

ALTER TABLE simplesheets ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE simplesheets FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS simplesheets_select ON simplesheets;

--> statement-breakpoint

CREATE POLICY simplesheets_select ON simplesheets
  FOR SELECT
  USING (user_is_workspace_member(workspace_id, app_current_user_id()));

--> statement-breakpoint

GRANT SELECT ON simplesheets TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE INSERT, UPDATE, DELETE ON simplesheets FROM blitz_app, blitz_api_app;
