-- Pass 28 — SuperDoc migration
--
-- Documents are now DOCX files persisted via the `files` table (GCS).
-- We no longer store Slate JSON or BCM in the `documents` row.
--
-- This is destructive: all existing document rows are purged. The
-- product has not launched so nothing important is lost. Any in-flight
-- legacy-format clients will fail their next save — acceptable since
-- the `documents` route shape changes in the same deploy.
--
-- NOTE: do not wrap this file in BEGIN;/COMMIT;. Drizzle's
-- postgres-js migrator already runs each migration inside its own
-- transaction; a nested BEGIN would cause this migration to silently
-- abort. 0009_superdoc_fixup.sql is the idempotent recovery that runs
-- if this one ever failed in production.

TRUNCATE TABLE documents;

ALTER TABLE documents DROP COLUMN IF EXISTS content;
ALTER TABLE documents DROP COLUMN IF EXISTS content_bcm;

ALTER TABLE documents
  ADD COLUMN file_id uuid REFERENCES files(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_documents_file_id ON documents(file_id);
