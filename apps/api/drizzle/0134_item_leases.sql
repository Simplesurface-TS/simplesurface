-- Migration 0134: check-out (K7, collaboration; approved by the lead, 30 Oct).
--
-- item_leases: who has a simpledoc or an Office file checked out, and until when. One row per item (the document id
-- is the primary key), so one holder at a time. Acquired by ONE statement on the server (lib/collab/leases.ts):
--   INSERT … ON CONFLICT (item_id) DO UPDATE … WHERE item_leases.expires_at < now() OR item_leases.holder_id = caller
-- A lease whose expires_at has passed is free; the server writes the holder's version the first time it sees the
-- lapse, then deletes the row.
--
-- file_versions: every save of a Word, Excel or PowerPoint file keeps its own stored copy (the save callback writes a
-- new object each time instead of overwriting one), and a check-in, a release or an expiry points a row at the copy
-- that was current. Numbered per document.
--
-- simple_doc_versions.checkin_n: a simpledoc version written by a check-in (or a release, or an expiry) carries its
-- check-in number, and is exempt from the newest-50 prune. Null for every other version, as today.
--
-- RLS: a member of the workspace reads both tables. Writes go only through the server's routes, on the privileged
-- handle after the route's own role check: INSERT, UPDATE and DELETE are revoked from the runtime roles.
--
-- Additive and online: two new empty tables, their indexes and policies, and one nullable column with no default.
-- Re-runnable: IF NOT EXISTS everywhere, DROP POLICY IF EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS item_leases (
  item_id       uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  item_type     text NOT NULL,
  holder_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  acquired_at   timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  CONSTRAINT item_leases_type_chk CHECK (item_type IN ('simpledoc', 'file'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS item_leases_workspace_idx ON item_leases (workspace_id);

--> statement-breakpoint

ALTER TABLE item_leases ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE item_leases FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS item_leases_select ON item_leases;

--> statement-breakpoint

CREATE POLICY item_leases_select ON item_leases
  FOR SELECT
  USING (user_is_workspace_member(workspace_id, app_current_user_id()));

--> statement-breakpoint

GRANT SELECT ON item_leases TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE INSERT, UPDATE, DELETE ON item_leases FROM blitz_app, blitz_api_app;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS file_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  n             integer NOT NULL,
  storage_path  text NOT NULL,
  size_bytes    integer NOT NULL DEFAULT 0,
  reason        text NOT NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_versions_reason_chk CHECK (reason IN ('save', 'checkin', 'released', 'expired')),
  CONSTRAINT file_versions_document_n_key UNIQUE (document_id, n)
);

--> statement-breakpoint

ALTER TABLE file_versions ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE file_versions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS file_versions_select ON file_versions;

--> statement-breakpoint

CREATE POLICY file_versions_select ON file_versions
  FOR SELECT
  USING (user_is_workspace_member(workspace_id, app_current_user_id()));

--> statement-breakpoint

GRANT SELECT ON file_versions TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE INSERT, UPDATE, DELETE ON file_versions FROM blitz_app, blitz_api_app;

--> statement-breakpoint

ALTER TABLE simple_doc_versions ADD COLUMN IF NOT EXISTS checkin_n integer;
