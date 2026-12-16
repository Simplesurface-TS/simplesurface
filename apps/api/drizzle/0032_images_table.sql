-- Migration 0032: images table.
--
-- Sprint 37A — image as a first-class canvas primitive.
--
-- Pre-37A every image on the canvas was a Sprint-15 PDF region
-- extraction (`pdf_extractions` row) rendered through a transient
-- 1h GCS V4 signed URL. The signed URL expired in place; reload
-- the canvas after lunch and your images broke. 37A introduces a
-- second, primary path: drag-drop or pick an image file, store
-- bytes in GCS at `images/{workspaceId}/{uuid}.{ext}`, render via
-- the `/api/images/{imageId}` proxy. No expiry, no refresh dance.
--
-- The `images` table holds metadata for the new path. PDF-extract
-- images keep using `pdf_extractions` (with `block.data.source =
-- "pdf-extract"`) — migrating the legacy renderer to the proxy
-- is a follow-up, deliberately deferred so the new code path
-- doesn't gate on a backfill.
--
-- Privileges:
--   * GRANTs to blitz_app + blitz_api_app inherit from migration
--     0021's ALTER DEFAULT PRIVILEGES — no explicit GRANT block
--     needed when the table is created via blitz_migrator.
--
-- RLS:
--   * Same isolation pattern as pdf_extractions / moe_sources:
--     workspace_id IN (workspace_members where user_id =
--     app_current_user_id()).
--   * ENABLE + FORCE so policies evaluate even if a future role
--     gets BYPASSRLS by accident (matches migration 0031).
--
-- Idempotency: CREATE TABLE/INDEX IF NOT EXISTS + CREATE POLICY
-- guarded; re-running on a caught-up DB is a no-op. The
-- migration-replay step in Cloud Build verifies this on every push.

CREATE TABLE IF NOT EXISTS images (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- GCS object path; canonical form `images/{workspaceId}/{uuid}.{ext}`.
  -- Wider than 256 because the workspace-id segment alone is 36 chars
  -- + the bucket-relative prefix; 1000 mirrors documents.storage_path.
  gcs_path              varchar(1000) NOT NULL,
  -- Validated MIME at upload time; restricted to PNG/JPEG/WebP for
  -- the user-upload path. Stored verbatim so the proxy GET handler
  -- can echo Content-Type without re-detecting from bytes.
  mime_type             varchar(255) NOT NULL,
  size_bytes            integer NOT NULL CHECK (size_bytes >= 0),
  width_px              integer NOT NULL CHECK (width_px > 0),
  height_px             integer NOT NULL CHECK (height_px > 0),
  uploaded_by_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS images_workspace_idx
  ON images(workspace_id);

--> statement-breakpoint

ALTER TABLE images ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE images FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY images_isolation ON images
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
