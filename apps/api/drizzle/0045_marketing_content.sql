-- Migration 0045: marketing_content + marketing_images — the unified,
-- admin-editable content engine behind the public marketing site
-- (blog posts, docs, legal pages, and standalone pages like pricing).
--
-- Why this exists:
--   landing_copy (migration 0041) overrides pre-existing strings on the
--   hardcoded landing page. It cannot create new pages, sections, rich
--   content, or images. The marketing workstream needs a real content
--   model so a non-technical founder can publish a blog, docs, and
--   legal/pricing pages from inside the app — no deploy, no PR.
--
-- Read / write boundary mirrors landing_copy, with ONE change: content
-- has a draft/published lifecycle, so the public SELECT policy is gated
-- on status='published' (not USING(true)). Drafts and soft-deleted rows
-- are invisible to the runtime role (blitz_api_app, NO BYPASSRLS) by
-- construction; admin reads/writes go through adminDb (BYPASSRLS) in the
-- audited admin route — same path every other admin write uses.
--
-- Privileges: table privileges to blitz_app + blitz_api_app inherit from
-- migration 0021's ALTER DEFAULT PRIVILEGES (tables created via
-- blitz_migrator). No explicit GRANT block — same as 0041 / 0032.

CREATE TABLE marketing_content (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Content family. 'post' = blog, 'doc' = help/product docs,
  -- 'legal' = Terms/Privacy, 'page' = standalone editable page
  -- (e.g. pricing). The frontend owns routing per kind.
  kind          text NOT NULL CHECK (kind IN ('post', 'doc', 'legal', 'page')),

  -- URL slug, unique within a kind among live (non-deleted) rows.
  slug          text NOT NULL,
  title         text NOT NULL,

  -- Short summary for cards / SEO description. Optional.
  excerpt       text,

  -- Canonical body as Tiptap document JSON (re-editing fidelity).
  body_json     jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Server-sanitized HTML rendered from the editor on save; what the
  -- public pages and RSS render. Empty until first save.
  body_html     text NOT NULL DEFAULT '',

  -- Cover image (blog cards / OG). Resolves through the /content-images
  -- public proxy.
  cover_image_url text,

  -- Blog tags.
  tags          text[] NOT NULL DEFAULT '{}',

  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at  timestamptz,

  -- Docs grouping + within-group ordering (nav sections); also orders
  -- 'page'/'legal' rows where relevant.
  doc_group     text,
  sort_order    integer NOT NULL DEFAULT 0,

  -- Optional SEO overrides; fall back to title / excerpt when null.
  seo_title       text,
  seo_description text,

  created_by_user_id uuid NOT NULL REFERENCES users(id),
  updated_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  -- Soft delete (house pattern, migration 0016). Slug uniqueness is
  -- scoped to live rows so a slug frees up after delete.
  deleted_at    timestamptz
);

--> statement-breakpoint

-- Slug unique per kind among live rows only.
CREATE UNIQUE INDEX marketing_content_kind_slug_live_idx
  ON marketing_content(kind, slug)
  WHERE deleted_at IS NULL;

--> statement-breakpoint

-- Listing index: published rows of a kind, newest first.
CREATE INDEX marketing_content_kind_status_published_idx
  ON marketing_content(kind, status, published_at DESC);

--> statement-breakpoint

ALTER TABLE marketing_content ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE marketing_content FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Public SELECT — the runtime role reads ONLY published, live rows.
-- Drafts + soft-deleted rows are invisible to it; admin preview of
-- drafts goes through adminDb (BYPASSRLS). No INSERT/UPDATE/DELETE
-- policy → writes are blocked under the runtime role and only happen
-- via adminDb in the audited admin route.
CREATE POLICY marketing_content_public_read ON marketing_content
  FOR SELECT
  USING (status = 'published' AND deleted_at IS NULL);

--> statement-breakpoint

-- marketing_images — bytes for cover / inline images on the public
-- marketing site. Unlike `images` (workspace-scoped, RLS by
-- membership), these are PUBLIC: they render on simplesurface.ai for
-- anonymous visitors. Stored in GCS at `marketing/{uuid}.{ext}` and
-- served via the public `GET /content-images/:id` proxy.
CREATE TABLE marketing_images (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gcs_path      varchar(1000) NOT NULL,
  mime_type     varchar(255) NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes >= 0),
  width_px      integer NOT NULL CHECK (width_px > 0),
  height_px     integer NOT NULL CHECK (height_px > 0),
  uploaded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

ALTER TABLE marketing_images ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE marketing_images FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Public SELECT — the proxy resolves the GCS path under the runtime
-- role before streaming. Image metadata is not sensitive (the bytes
-- are served publicly anyway). Writes go via adminDb in the audited
-- admin upload route — no write policy here.
CREATE POLICY marketing_images_public_read ON marketing_images
  FOR SELECT
  USING (true);
