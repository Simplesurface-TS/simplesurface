-- Migration 0023: pdf_extractions table.
--
-- Sprint 15 (HW#2 steps 1+2). Per-region provenance for PDF box-
-- select extractions. Mirrors the moe_sources pattern from
-- migration 0010 so the existing citations machinery (badge,
-- sources panel filter) picks up extracted artifacts without
-- parallel code paths.
--
-- Wire model:
--
--   * pdf_extractions — one row per box-select extraction. Holds
--     the source PDF + page + bbox (PDF point space, normalized
--     0–1) + kind (table or image) + cost incurred. The
--     synthesized source_id ("p1", "p2", …) is workspace-scoped
--     and used to plug into the existing moe_citations table:
--
--       INSERT INTO moe_citations (workspace_id, session_id,
--         source_id, artifact_type, artifact_id)
--       VALUES (wsid, pdf_extraction.id, pdf_extraction.source_id,
--         'block', canvas_block.id);
--
--     The moe_citations.session_id column is just a UUID with no
--     FK; it doesn't enforce that sessions are Moe runs. Reusing
--     it lets <BlockSourcesBadge> render extracted-region
--     artifacts via the existing query path without code change.
--
-- Privileges:
--   * GRANTs to blitz_app + blitz_api_app inherit from migration
--     0021's ALTER DEFAULT PRIVILEGES — no explicit GRANT block
--     needed when the table is created via blitz_migrator.
--
-- RLS:
--   * Same isolation pattern as moe_sources: workspace_id IN
--     (workspace_members where user_id = app_current_user_id()).
--   * ENABLE + FORCE so policies evaluate even if a future role
--     gets BYPASSRLS by accident.
--
-- Idempotency: CREATE TABLE/INDEX IF NOT EXISTS + CREATE POLICY
-- guarded; re-running on a caught-up DB is a no-op. The
-- migration-replay step in Cloud Build (Sprint 14 B1) verifies
-- this on every push.

CREATE TABLE IF NOT EXISTS pdf_extractions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  document_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number     integer NOT NULL CHECK (page_number >= 1),
  -- bbox holds { x0, y0, x1, y1 } as normalized 0–1 floats,
  -- top-left origin, relative to the page mediabox.
  bbox            jsonb NOT NULL,
  kind            varchar(20) NOT NULL CHECK (kind IN ('table', 'image')),
  -- Synthesized stable id, format `p\d+`, unique per workspace.
  -- Plugs into moe_citations.source_id without collision because
  -- moe sources are `s\d+`.
  source_id       text NOT NULL,
  -- GCS object path for kind='image'. NULL for kind='table'.
  gcs_path        varchar(1000),
  -- USD cost incurred at extraction time (Document AI Standard
  -- tier ≈ $0.05/page; one row = one billed page). Sprint 16
  -- (billing) will roll this up to credit metering; Sprint 15
  -- only logs it.
  cost_usd        numeric(10, 6) NOT NULL DEFAULT 0,
  extracted_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  extracted_at    timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS pdf_extractions_workspace_idx
  ON pdf_extractions(workspace_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS pdf_extractions_document_idx
  ON pdf_extractions(document_id);

--> statement-breakpoint

-- Workspace-scoped uniqueness on source_id so the synth-id space
-- can't collide within a single workspace's badge rendering.
CREATE UNIQUE INDEX IF NOT EXISTS pdf_extractions_source_id_unique
  ON pdf_extractions(workspace_id, source_id);

--> statement-breakpoint

ALTER TABLE pdf_extractions ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE pdf_extractions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY pdf_extractions_isolation ON pdf_extractions
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );
