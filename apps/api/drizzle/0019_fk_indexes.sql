-- Migration 0019: FK indexes (P2 hygiene).
--
-- Sprint 12.6 (D2.6). Postgres doesn't auto-index foreign keys —
-- inbound FK lookups (e.g. listing every workspace owned by a
-- user, or every member of a workspace) full-scan without
-- supporting indexes. The list-by-org dashboard query is the most
-- visible consumer, but the FK indexes also accelerate ON DELETE
-- CASCADE checks and `JOIN ... USING(fk)` paths that show up in
-- audit / observability queries.
--
-- Selected indexes (the ones whose absence shows up in EXPLAIN
-- output today):
--   - workspaces(org_id)            — dashboard listing per org
--   - workspaces(owner_id)          — "my workspaces" filter
--   - workspace_members(user_id)    — "my workspaces" join
--   - documents(file_id) PARTIAL    — Sprint 12.5h compat shim
--                                     (/files/:fileId/* compat
--                                     looks up by file_id)
--
-- Partial on documents.file_id because legacy unsaved blank docs
-- can have file_id IS NULL and we never look those up by file_id.

CREATE INDEX IF NOT EXISTS workspaces_org_id_idx
  ON workspaces (org_id);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspaces_owner_id_idx
  ON workspaces (owner_id);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_members_user_id_idx
  ON workspace_members (user_id);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS documents_file_id_idx
  ON documents (file_id)
  WHERE file_id IS NOT NULL;
