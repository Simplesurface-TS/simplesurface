-- Migration 0010: Moe sources + citations.
--
-- Sprint 5 (inline-citations floor). Adds persistent storage for
-- the provenance trail that Moe's `web_search` + `cite` tools
-- produce during a run, so the workspace sources panel and canvas
-- block badges have something to read on reload.
--
-- Two tables:
--
--   * moe_sources — one row per source surfaced by web_search in
--     a given Moe run (session). Session-scoped stable source_id
--     (`s1`, `s2`, …) + metadata for rendering.
--
--   * moe_citations — one row per (source → artifact) edge. An
--     artifact is a block / document / sheet / slide / chat turn.
--     The unique index makes re-applying a mutation idempotent;
--     the (artifact_type, artifact_id) index drives the "sources
--     cited by this block" filter in the UI.
--
-- RLS policies mirror the existing canvas_states / document_states
-- pattern in migration 0005 — dormant today because the API
-- connects as the superuser, but present so the tightening step
-- later is a single `FORCE ROW LEVEL SECURITY` away.

CREATE TABLE IF NOT EXISTS moe_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  source_id text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  published_at timestamptz,
  excerpt text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_sources_session_source_unique
  ON moe_sources(session_id, source_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_sources_workspace_session_idx
  ON moe_sources(workspace_id, session_id);

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_citations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  source_id text NOT NULL,
  artifact_type text NOT NULL,
  artifact_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_citations_edge_unique
  ON moe_citations(workspace_id, session_id, source_id, artifact_type, artifact_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_citations_workspace_session_idx
  ON moe_citations(workspace_id, session_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_citations_artifact_idx
  ON moe_citations(artifact_type, artifact_id);

--> statement-breakpoint

-- RLS: same pattern as canvas_states / document_states / files.
-- Dormant until we move off the superuser role; kept here so
-- defense-in-depth is ready without a follow-up migration.

ALTER TABLE moe_sources ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY moe_sources_isolation ON moe_sources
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

--> statement-breakpoint

ALTER TABLE moe_citations ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY moe_citations_isolation ON moe_citations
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
