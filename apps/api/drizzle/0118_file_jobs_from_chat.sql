-- Migration 0118: a file can be made from the chat, not only from a report (the file maker, apps/api/src/file-maker).
--
-- An Excel workbook is now built from a chat answer and the analyst's uploads, so a file_jobs row may have no report:
-- document_id becomes nullable. Rows for slides and Word files still name their report. The partial unique index
-- (one running job per report and format) is unchanged; rows without a report are not limited by it (NULLs are
-- distinct), so two chat workbooks can be made at once.
--
-- Idempotency: DROP NOT NULL is a no-op on a column that is already nullable.

ALTER TABLE file_jobs ALTER COLUMN document_id DROP NOT NULL;

-- A file made from the chat has no report, so the per-report index cannot stop a double click on Start from making two
-- jobs. At most one running job per offer: the second insert fails and the start answers 409 ("already being made").
CREATE UNIQUE INDEX IF NOT EXISTS file_jobs_one_running_per_offer_uidx
  ON file_jobs (offer_id)
  WHERE kind = 'job' AND status = 'running';
