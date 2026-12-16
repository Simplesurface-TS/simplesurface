-- Migration 0150: the public Library (26 Nov 2026 pilot).
--
-- A publication is a deliberate, admin-made public page at /library/<slug>: a title, a one-line finding, a summary, a
-- topic, and one or more items (a deck, its companion workbook, a report). Each item is a FROZEN snapshot of one of the
-- admin's documents, taken when it was published: the copy flow's own copy (lib/document-shares/copy-document.ts) of
-- the document as it stood, into a workspace of its own that is archived at birth (so it drops out of the admin's list
-- and nobody edits it by accident). The item names the document it was taken from and that document's version and
-- stored copy at the time. Later edits to the source never reach the public page; republishing takes new snapshots as
-- a new edition under the same slug. Nothing becomes public by sharing: share links (document_shares) are untouched.
--
-- publication_events is the pilot's funnel, one row per thing a reader did: a view (with where they came from: search,
-- an AI assistant, direct, other), a slide moved, a source opened, Open in Simplesurface clicked, a copy made, a sign-up
-- completed on the way to a copy. `visitor_id` is a random id the reader's browser keeps (no cookie, no address, no
-- personal data); `user_id` and the copy's ids are set only on a copy and a sign-up. The first meaningful edit in a copy
-- is read from the copy itself (a source added, a version saved) when the funnel is read, not written here.
--
-- workspaces.created_from_publication_item_id: which published item a reader's copy was made from (as
-- created_from_share_id is for share links; not FK'd for the same reason: attribution outlives the item). The partial
-- unique index is the copy route's race backstop, one copy per (item, reader), as migration 0106's is for shares.
--
-- RLS on with no policy, and nothing granted to the runtime roles: only adminDb (BYPASSRLS) reads or writes the three
-- tables (the public reader has no session; the admin routes are platform-admin only).
--
-- Additive and online: three new empty tables, one nullable column without a default (no rewrite), indexes on empty
-- or sparse data. Re-runnable: IF NOT EXISTS throughout.

CREATE TABLE IF NOT EXISTS publications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  title           text NOT NULL,
  finding         text NOT NULL,
  summary         text NOT NULL DEFAULT '',
  topic           text NOT NULL DEFAULT '',
  edition         integer NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'unpublished')),
  featured        boolean NOT NULL DEFAULT false,
  first_published_at timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz NOT NULL DEFAULT now(),
  unpublished_at  timestamptz,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publication_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  publication_id        uuid NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  edition               integer NOT NULL,
  position              integer NOT NULL,
  role                  text NOT NULL CHECK (role IN ('deck', 'workbook', 'report')),
  title                 text NOT NULL,
  format                text NOT NULL,
  source_document_id    uuid REFERENCES documents(id) ON DELETE SET NULL,
  source_version        integer NOT NULL,
  source_storage_path   text,
  snapshot_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  snapshot_document_id  uuid REFERENCES documents(id) ON DELETE SET NULL,
  reader                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (publication_id, edition, position)
);

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publication_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  publication_id     uuid NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  item_id            uuid REFERENCES publication_items(id) ON DELETE SET NULL,
  edition            integer,
  type               text NOT NULL CHECK (type IN ('view', 'slide_moved', 'source_opened', 'open_clicked', 'copy_created', 'signup_completed')),
  referrer_class     text CHECK (referrer_class IN ('search', 'ai', 'direct', 'other')),
  visitor_id         text CHECK (visitor_id IS NULL OR length(visitor_id) <= 64),
  user_id            uuid,
  copy_workspace_id  uuid,
  copy_document_id   uuid,
  created_at         timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS publication_events_publication_type_idx ON publication_events (publication_id, type, created_at);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS publication_events_user_idx ON publication_events (user_id) WHERE user_id IS NOT NULL;

--> statement-breakpoint

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS created_from_publication_item_id uuid;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workspaces_created_from_publication_item_owner_unique
  ON workspaces (created_from_publication_item_id, owner_id)
  WHERE created_from_publication_item_id IS NOT NULL;

--> statement-breakpoint

ALTER TABLE publications ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE publications FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE publication_items ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE publication_items FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE publication_events ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE publication_events FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

REVOKE ALL ON publications FROM blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE ALL ON publication_items FROM blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE ALL ON publication_events FROM blitz_app, blitz_api_app;
