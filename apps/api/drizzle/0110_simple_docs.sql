-- Migration 0110: simple_docs — native collaborative rich-text documents.
--
-- A "simple.doc" is a `documents` row with format='simpledoc' plus one
-- row here. `yjs_state` holds the canonical CRDT state (the source of
-- truth); `content_json` / `content_text` / `word_count` are a
-- denormalised snapshot rewritten on every persist — by the embedded
-- Hocuspocus Database extension during live editing, and by the agent
-- edit API (`POST /documents/:id/simpledoc/edit`) otherwise. `version`
-- is a monotonic counter the agent API uses for optimistic concurrency.
--
-- No GCS object: unlike docx/pptx/xlsx a simple.doc has no file
-- rendition. The public share view renders `content_json` -> HTML on
-- the fly (docToHTML), pinned to the share's published version.
--
-- RLS mirrors document_shares (migration 0105): access follows
-- membership of the workspace that owns the parent document. simple_docs
-- has no workspace_id of its own, so the policy joins through
-- `documents` -> `workspace_members`.
--
-- Idempotency: CREATE TABLE IF NOT EXISTS + guarded CREATE POLICY + a
-- DROP CONSTRAINT IF EXISTS / ADD CONSTRAINT swap for the documents
-- format CHECK. Re-running on a caught-up DB is a no-op.

CREATE TABLE IF NOT EXISTS simple_docs (
  document_id   uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  yjs_state     bytea NOT NULL,
  content_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_text  text  NOT NULL DEFAULT '',
  word_count    integer NOT NULL DEFAULT 0,
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users(id) ON DELETE SET NULL
);

--> statement-breakpoint

ALTER TABLE simple_docs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE simple_docs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'simple_docs'
      AND policyname = 'simple_docs_isolation'
  ) THEN
    CREATE POLICY simple_docs_isolation ON simple_docs
      USING (
        document_id IN (
          SELECT d.id
          FROM documents d
          JOIN workspace_members wm ON wm.workspace_id = d.workspace_id
          WHERE wm.user_id = app_current_user_id()
        )
      )
      WITH CHECK (
        document_id IN (
          SELECT d.id
          FROM documents d
          JOIN workspace_members wm ON wm.workspace_id = d.workspace_id
          WHERE wm.user_id = app_current_user_id()
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON simple_docs TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- Extend the documents.format CHECK constraint (migration 0017) to
-- allow the new 'simpledoc' value.
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_format_check;

--> statement-breakpoint

ALTER TABLE documents
  ADD CONSTRAINT documents_format_check
    CHECK (format IN ('docx', 'pptx', 'xlsx', 'pdf', 'image', 'other', 'simpledoc'));
