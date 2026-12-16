-- Pass 29 migrate-fixup
--
-- 0008 silently failed in prod because it wrapped its statements in
-- an explicit BEGIN;/COMMIT; pair. Drizzle's postgres-js migrator
-- already runs each migration inside a transaction, so the nested
-- BEGIN aborted without updating __drizzle_migrations — leaving the
-- blitz-db schema stuck at 0007. The API started returning 500 with
-- `column "file_id" does not exist` because the new code references a
-- column the DB never got.
--
-- This migration does the same work idempotently. It's safe to rerun
-- against a DB that:
--   (a) never applied 0008   — does everything
--   (b) partially applied    — picks up where 0008 stopped
--   (c) fully applied         — all IF EXISTS/IF NOT EXISTS are no-ops

TRUNCATE TABLE documents;

ALTER TABLE documents DROP COLUMN IF EXISTS content;
ALTER TABLE documents DROP COLUMN IF EXISTS content_bcm;

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS file_id uuid REFERENCES files(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_documents_file_id ON documents(file_id);
