-- Migration 0126: the Moe content store (bench Edit → Publish). Prompts, skills, copy, model picks and settings are
-- live content: an admin drafts, tests and evaluates, then publishes a new version; every instance reloads it.
--
-- All three tables are admin-only, same posture and mechanism as 0119_moe_bench: blitz_api_app holds table grants
-- through 0021's ALTER DEFAULT PRIVILEGES, and the deny is RLS enabled + forced with NO policy, so the runtime role
-- sees no row and writes none. Only adminDb (blitz_migrator, BYPASSRLS) reads or writes them: the loader
-- (apps/api/src/moe-content/) and the /admin/moe/bench/content routes.
--
-- moe_content_versions: one row per published version. Version 0 = the repo defaults. `overrides` is the FULL
--   snapshot { key: { v, base } } (base = hash of the repo default at publish), so a reload is one row read and a
--   rollback copies one row. The version primary key is the publish compare-and-swap. 2 MB cap per version.
-- moe_content_drafts: each admin's unpublished edits, one row per key. value NULL = reset to the repo default.
-- moe_content_evals: an eval of an admin's drafts against live (or the recording); plan and results on the server.
--
-- Idempotency: CREATE ... IF NOT EXISTS; the version 0 seed is ON CONFLICT DO NOTHING.
--
-- Renumbered from 0123 (idx 121) to 0126 (idx 124) so it lands after the launch release's 0123-0125. A database that
-- already ran it as 0123 (a local build) runs it again here: every statement must stay safe to repeat (CREATE ... IF
-- NOT EXISTS, ON CONFLICT DO NOTHING, ENABLE/FORCE ROW LEVEL SECURITY are no-ops when already set).

CREATE TABLE IF NOT EXISTS moe_content_versions (
  version           INTEGER PRIMARY KEY,
  prev_version      INTEGER REFERENCES moe_content_versions(version),
  overrides         JSONB NOT NULL,
  changes           JSONB NOT NULL DEFAULT '[]'::jsonb,
  rolled_back_from  INTEGER,
  note              TEXT NOT NULL DEFAULT '',
  eval_id           UUID,
  eval_summary      JSONB,
  bytes             INTEGER NOT NULL CHECK (bytes <= 2097152),
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

INSERT INTO moe_content_versions (version, overrides, note, bytes)
VALUES (0, '{}'::jsonb, 'Repo defaults', 2)
ON CONFLICT DO NOTHING;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_content_drafts (
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  value         JSONB,
  base_version  INTEGER NOT NULL,
  base_hash     TEXT,
  tests         JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS moe_content_evals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  draft_hash    TEXT NOT NULL,
  live_version  INTEGER NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('both', 'vs_recording')),
  cap_usd       NUMERIC(8, 4) NOT NULL,
  spent_usd     NUMERIC(8, 4) NOT NULL DEFAULT 0,
  status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'capped', 'stopped', 'failed')),
  plan          JSONB NOT NULL,
  results       JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary       JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_content_evals_draft_idx ON moe_content_evals (created_by, draft_hash, created_at DESC);

--> statement-breakpoint

ALTER TABLE moe_content_versions ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_content_versions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_content_drafts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_content_drafts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_content_evals ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_content_evals FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: RLS forced with no policy (the default-privilege grants give blitz_api_app no row); only adminDb
-- reads/writes.
