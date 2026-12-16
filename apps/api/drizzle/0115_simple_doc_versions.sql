-- Migration 0115: simple_doc_versions + simple_docs.moe_section_hashes — smart update (/update).
--
-- simple_doc_versions holds restorable snapshots of a simple.doc: one is saved BEFORE every Moe
-- section update (POST /documents/:id/simpledoc/sections) and before every restore, so each change
-- can be undone. yjs_state is the full Yjs state at that moment (what a restore writes back);
-- content_json / word_count are its derived snapshot for listing and previews. moe_update_id ties a
-- snapshot to the chat update that followed it. The API keeps the newest 50 per document (pruned on
-- insert).
--
-- simple_docs.moe_section_hashes maps a section id (heading sid) to the hash of that section's own
-- content right after Moe last wrote it. A section whose current hash differs was edited by the
-- analyst since, and Moe treats it as protected.
--
-- RLS mirrors simple_docs (migration 0110): access follows membership of the workspace that owns the
-- parent document, joined through documents -> workspace_members.
--
-- Idempotency: CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, guarded CREATE POLICY.

CREATE TABLE IF NOT EXISTS simple_doc_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  yjs_state      bytea NOT NULL,
  content_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
  word_count     integer NOT NULL DEFAULT 0,
  reason         text NOT NULL DEFAULT '',
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  moe_update_id  text,
  -- simple_docs.moe_section_hashes at snapshot time, so a restore also restores which sections
  -- count as "Moe's text" (an undone Moe update must not look like an analyst edit).
  moe_section_hashes jsonb NOT NULL DEFAULT '{}'::jsonb
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS simple_doc_versions_document_created_idx
  ON simple_doc_versions (document_id, created_at DESC);

--> statement-breakpoint

ALTER TABLE simple_doc_versions ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE simple_doc_versions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'simple_doc_versions'
      AND policyname = 'simple_doc_versions_isolation'
  ) THEN
    CREATE POLICY simple_doc_versions_isolation ON simple_doc_versions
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

GRANT SELECT, INSERT, UPDATE, DELETE ON simple_doc_versions TO blitz_app, blitz_api_app;

--> statement-breakpoint

ALTER TABLE simple_docs ADD COLUMN IF NOT EXISTS moe_section_hashes jsonb NOT NULL DEFAULT '{}'::jsonb;
