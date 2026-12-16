-- !!! SYNC CONTRACT (Sprint 13 B7) !!!
-- The CASE expression in step 4 (mime_type → format mapping) MUST
-- stay in sync with `mimeToDocumentFormat()` in
-- packages/shared/src/validation/canvas.ts. The two encode the same
-- decision but live on opposite sides of the wire: this CASE
-- backfills legacy `files` rows once (at deploy), the TS function
-- runs on every fresh upload. If they drift, a file uploaded post-
-- migration gets a different `format` value than the same MIME on
-- a row backfilled by this migration — the sidebar icon, viewer
-- choice, and CHECK-constraint outcome diverge by row vintage.
-- CTPO will manually diff these two at hand-back. Do not edit one
-- without editing the other.
--
-- Migration 0017: unify `documents` and `files` into a single
-- user-facing entity.
--
-- Sprint 12.5h. Pre-12.5h the schema had two parallel tables:
--   * `documents` — multi-doc model (Pass 28 SuperDoc), one row per
--     OnlyOffice-native blank doc, with a nullable `file_id` FK to
--     the GCS-backed bytes;
--   * `files` — every uploaded artifact (PDFs, images, standalone
--     PPTX/XLSX/DOCX), with its own rename / delete / restore /
--     OnlyOffice-config code paths.
-- The frontend branched on `kind === "doc"` vs `kind === "file"`
-- everywhere, the recently-deleted endpoint had to merge two
-- queries, and rename failed differently for each side. This
-- migration folds files into documents with a discriminating
-- `format` column ('docx' | 'pptx' | 'xlsx' | 'pdf' | 'image' |
-- 'other'). After the cutover there is exactly one user-facing
-- table, one set of API endpoints, and one render path in the
-- sidebar.
--
-- Strategy:
--   1. Add the new columns to `documents` (nullable so we can
--      backfill in-place);
--   2. Backfill columns for documents that already have a backing
--      `files` row via `documents.file_id`;
--   3. Insert a `documents` row for every `files` row that ISN'T
--      yet linked (uploaded artifacts) — title from `files.name`,
--      `file_id` set to the existing GCS object id;
--   4. Promote `format` / `mime_type` / `size_bytes` to NOT NULL +
--      add the format CHECK constraint;
--   5. Drop the FK from `documents.file_id` → `files.id`. The
--      column stays as a plain UUID identifier of the GCS object
--      so the OnlyOffice download / save endpoints (which key
--      caches by file_id) keep working unchanged;
--   6. DROP TABLE `files` CASCADE.
--
-- Idempotency: this migration is one-shot — running it twice would
-- re-insert duplicate documents rows for the same files. The
-- guard against that is the `NOT EXISTS (... WHERE d.file_id =
-- f.id)` clause in step 3, which only fires when the files table
-- still exists. Step 6 drops it; on a re-run, step 3's reference
-- to `files` would error before any harm could happen, and the
-- migration journal entry should already be marked complete by
-- then anyway.
--
-- RLS: the `documents` policy already isolates by `workspace_id`,
-- so the inserted rows inherit the right access semantics
-- automatically. No policy change needed. The dropped `files`
-- policy goes away with its table.

-- 1. Add the new columns. All nullable for the backfill phase.
ALTER TABLE documents
  ADD COLUMN format VARCHAR(20),
  ADD COLUMN mime_type VARCHAR(255),
  ADD COLUMN size_bytes INTEGER,
  ADD COLUMN storage_path VARCHAR(1000),
  ADD COLUMN uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint

-- 2. Backfill columns on existing documents that already point at
-- a files row. Every legacy multi-doc row was DOCX-only, so
-- format='docx' is correct for the entire set.
UPDATE documents
   SET format       = 'docx',
       mime_type    = COALESCE(f.mime_type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
       size_bytes   = COALESCE(f.size_bytes, 0),
       storage_path = f.storage_path,
       uploaded_by  = COALESCE(f.uploaded_by, documents.updated_by)
  FROM files f
 WHERE documents.file_id = f.id;
--> statement-breakpoint

-- 3. Backfill the rare doc with NO file_id (briefly-created /
-- pre-first-save / GCS upload failed). Keep them as DOCX-format
-- so the OnlyOffice editor mounts cleanly the moment storage
-- recovers.
UPDATE documents
   SET format      = 'docx',
       mime_type   = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       size_bytes  = 0,
       uploaded_by = updated_by
 WHERE format IS NULL;
--> statement-breakpoint

-- 4. Insert a documents row for every files row that isn't already
-- linked. ROW_NUMBER() gives each inserted row a unique position
-- within its workspace (the correlated MAX subquery computes the
-- pre-INSERT high-water mark; ROW_NUMBER stacks new rows after
-- it). Creation timestamps are preserved from `files.created_at`
-- so the sidebar's "newest first" tie-breaker behaves naturally.
-- Soft-delete state is copied — a files row marked deleted in
-- 0016 stays deleted as a documents row.
INSERT INTO documents (
  workspace_id,
  title,
  file_id,
  format,
  mime_type,
  size_bytes,
  storage_path,
  uploaded_by,
  position,
  version,
  created_at,
  updated_at,
  updated_by,
  deleted_at
)
SELECT
  f.workspace_id,
  f.name,
  f.id,
  CASE
    WHEN f.mime_type LIKE 'application/pdf%'                              THEN 'pdf'
    WHEN f.mime_type LIKE '%spreadsheetml%' OR f.mime_type LIKE '%excel%' THEN 'xlsx'
    WHEN f.mime_type LIKE '%presentationml%' OR f.mime_type LIKE '%powerpoint%' THEN 'pptx'
    WHEN f.mime_type LIKE '%wordprocessingml%' OR f.mime_type LIKE '%word%'    THEN 'docx'
    WHEN f.mime_type LIKE 'image/%'                                       THEN 'image'
    ELSE 'other'
  END,
  f.mime_type,
  f.size_bytes,
  f.storage_path,
  f.uploaded_by,
  COALESCE(
    (SELECT MAX(d.position) FROM documents d WHERE d.workspace_id = f.workspace_id),
    -1
  ) + ROW_NUMBER() OVER (PARTITION BY f.workspace_id ORDER BY f.created_at, f.id),
  1,
  f.created_at,
  f.created_at,
  f.uploaded_by,
  f.deleted_at
FROM files f
WHERE NOT EXISTS (
  SELECT 1 FROM documents d WHERE d.file_id = f.id
);
--> statement-breakpoint

-- 5. Tighten constraints. format / mime_type / size_bytes are
-- NOT NULL after the backfill; storage_path stays nullable for
-- the brief window between document INSERT and first OnlyOffice
-- save when the GCS upload hasn't landed yet (the API used to
-- create the files row only on first upload).
ALTER TABLE documents
  ALTER COLUMN format     SET NOT NULL,
  ALTER COLUMN mime_type  SET NOT NULL,
  ALTER COLUMN size_bytes SET NOT NULL,
  ADD CONSTRAINT documents_format_check
    CHECK (format IN ('docx', 'pptx', 'xlsx', 'pdf', 'image', 'other'));
--> statement-breakpoint

-- 6. Drop the FK from documents.file_id → files.id so the table
-- can be dropped without violating referential integrity. The
-- column itself stays as an opaque UUID — OnlyOffice's download
-- callback URL and save endpoint key off `file_id` to identify
-- the GCS object, and switching that to docId would invalidate
-- every live editor session at deploy time.
ALTER TABLE documents
  DROP CONSTRAINT IF EXISTS documents_file_id_files_id_fk;
--> statement-breakpoint

-- 7. The files table is no longer referenced by application code
-- (Sprint 12.5h re-routes every read/write to `documents`). Drop
-- it. CASCADE catches any FK we might have missed (none should
-- remain — the only inbound was documents.file_id, dropped
-- above) and the table's RLS policies + indexes go with it.
DROP TABLE IF EXISTS files CASCADE;
--> statement-breakpoint

-- 8. New indexes. The sidebar filter ("show me PDFs in this
-- workspace") becomes a `WHERE workspace_id = ? AND format = ?`
-- query; a compound index keeps it cheap. We don't add a partial
-- index on `format = 'pdf'` etc. because format selectivity is
-- modest (5-6 values across the working set) and the planner
-- can use the compound index for any value.
CREATE INDEX documents_workspace_format_idx
  ON documents (workspace_id, format)
  WHERE deleted_at IS NULL;
