-- Migration 0105: document_shares — public share links (PLG doc sharing).
--
-- One row per share link. `token_hash` is the SHA-256 of the share token;
-- the plaintext token is returned to the owner exactly once at creation
-- and never persisted — a DB leak must not yield live links (same
-- posture as password hashing).
--
-- `workspace_id` is denormalised off `document_id` (both point at the
-- same document's workspace) purely so the RLS policy below can scope
-- ownership without a join, matching the `workspace_sources_isolation`
-- template (migration 0024).
--
-- `rendition_path` points at the GCS PDF built by
-- lib/onlyoffice/rendition.ts at publish time (PR A) — NULL for XLSX
-- shares, which are download-only and have no rendition. Anonymous
-- share-link viewers are served from GCS only; they never reach
-- OnlyOffice Document Server (deploy/onlyoffice.md — one VM, no
-- failover, shared with paying customers' live editing).
--
-- `revoked_at` NULL means live. The public routes (PR B) treat a
-- revoked share identically to a nonexistent one (404 either way) —
-- this table alone can't distinguish "never existed" from "revoked"
-- for an outside caller, which is the point.
--
-- Idempotency: CREATE TABLE/INDEX IF NOT EXISTS + CREATE POLICY guarded;
-- re-running on a caught-up DB is a no-op.

CREATE TABLE IF NOT EXISTS document_shares (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id           uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id          uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash            text NOT NULL UNIQUE,
  created_by            uuid REFERENCES users(id) ON DELETE SET NULL,
  published_version     integer NOT NULL,
  rendition_path        varchar(1000),
  rendition_bytes       integer NOT NULL DEFAULT 0,
  -- Governs ONLY the original, editable-format file
  -- (GET /public/shares/:token/download). The PDF rendition is
  -- always retrievable by anyone holding the link — viewing means
  -- serving bytes, and /rendition never checks this column. Named
  -- allow_original_download (not allow_download) so the column
  -- can't be misread as "prevents saving the PDF too".
  allow_original_download boolean NOT NULL DEFAULT true,
  revoked_at            timestamptz,
  view_count            integer NOT NULL DEFAULT 0,
  download_count        integer NOT NULL DEFAULT 0,
  onward_share_count    integer NOT NULL DEFAULT 0,
  copy_click_count      integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- token_hash is already UNIQUE (implicit btree index); the public
-- token-lookup route relies on that index, not a separate one.

CREATE INDEX IF NOT EXISTS document_shares_document_idx
  ON document_shares(document_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS document_shares_workspace_idx
  ON document_shares(workspace_id);

--> statement-breakpoint

ALTER TABLE document_shares ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE document_shares FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY document_shares_isolation ON document_shares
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

GRANT SELECT, INSERT, UPDATE, DELETE ON document_shares TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- Attribution: which share link a workspace was cloned from ("Make a
-- copy"). Nullable, and deliberately NOT FK'd to document_shares — so
-- attribution survives the share row being deleted later (same
-- reasoning as erased_trial_markers, migration 0103, not being FK'd
-- to users). Written by the copy flow, a LATER slice — this column
-- lands unused, on purpose. Attribution can't be retrofitted: every
-- workspace created before this column exists is permanently
-- unattributable, so it ships now even though nothing writes it yet.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS created_from_share_id UUID;
