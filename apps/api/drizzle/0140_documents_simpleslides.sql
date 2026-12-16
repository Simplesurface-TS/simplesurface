-- Migration 0140: simpleslides (slice 1). A deck Moe makes as HTML pages is a `documents` row with
-- format='simpleslides': its pages are one JSON file in storage (storage_path), so versions, the Bin and the
-- documents list hold it as they hold any file. Nothing else changes.
--
-- Extends the documents.format CHECK (migrations 0017, 0110) with the new value. Additive and online: the new
-- constraint is added NOT VALID (no scan under the lock) and validated after, so writes wait only for the swap.
-- Re-runnable: DROP ... IF EXISTS before each ADD.

ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_format_check;

--> statement-breakpoint

ALTER TABLE documents
  ADD CONSTRAINT documents_format_check
    CHECK (format IN ('docx', 'pptx', 'xlsx', 'pdf', 'image', 'other', 'simpledoc', 'simpleslides')) NOT VALID;

--> statement-breakpoint

ALTER TABLE documents VALIDATE CONSTRAINT documents_format_check;
