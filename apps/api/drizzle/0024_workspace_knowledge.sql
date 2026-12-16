-- Migration 0024: workspace knowledge layer.
--
-- Sprint 16 Phase 1 §3.2. Builds the typed Postgres fact-store every
-- Sprint 16+ skill consumes. Per CTPO Q1-Q10 + Phase 1 plan §3.2.
--
-- Tables created:
--   * workspace_entities   — companies, markets, segments, geos, products
--   * workspace_sources    — provenance (pdf_region, web_url, user_input, extracted_table)
--   * predicates           — global registry; populated by seed-predicates.ts at boot
--   * workspace_facts      — bi-temporal claim store (the heart of the layer)
--   * workspace_assumptions — versioned analyst-stated or skill-derived inputs
--   * skill_runs           — one row per skill execution (input, output|refusal|error, cost, latency)
--   * fx_rates             — global FX cache for Q7 sync-on-write currency normalization
--
-- RLS pattern matches existing tables (moe_sources, pdf_extractions, etc.):
--   ENABLE + FORCE row level security
--   Policy: workspace_id IN (workspace_members where user_id = app_current_user_id())
--   Predicates table is global (no RLS) — read by everyone, write by migrator only
--
-- Privileges inherited via ALTER DEFAULT PRIVILEGES from migration 0021;
-- explicit GRANT lines kept here to defend against the default-grants
-- not-yet-effective edge case during fresh-DB replay.
--
-- Idempotency: CREATE TABLE/INDEX IF NOT EXISTS + CREATE POLICY guarded;
-- re-running on a caught-up DB is a no-op. The migration-replay step
-- in Cloud Build (Sprint 14 B1) verifies this on every push.

-- ────────────────────────────────────────────────────────────────
-- workspace_entities
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_entities (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type            varchar(20) NOT NULL CHECK (type IN ('company','market','segment','geography','product')),
  canonical_name  text NOT NULL,
  aliases         text[] NOT NULL DEFAULT ARRAY[]::text[],
  parent_id       uuid REFERENCES workspace_entities(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workspace_entities_canonical_unique
  ON workspace_entities(workspace_id, type, canonical_name);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_entities_lookup
  ON workspace_entities(workspace_id, type);

--> statement-breakpoint

ALTER TABLE workspace_entities ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_entities FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_entities_isolation ON workspace_entities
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

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_entities TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- workspace_sources
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_sources (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type            varchar(20) NOT NULL CHECK (type IN ('pdf_region','web_url','user_input','extracted_table')),
  reference       jsonb NOT NULL,
  title           text,
  content_hash    text,
  retrieved_at    timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_sources_workspace_idx
  ON workspace_sources(workspace_id);

--> statement-breakpoint

-- Dedupe by content_hash within a workspace (only when hash is set).
CREATE UNIQUE INDEX IF NOT EXISTS workspace_sources_content_hash_unique
  ON workspace_sources(workspace_id, content_hash)
  WHERE content_hash IS NOT NULL;

--> statement-breakpoint

ALTER TABLE workspace_sources ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_sources FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_sources_isolation ON workspace_sources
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

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_sources TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- predicates (global; populated by seed-predicates.ts at boot)
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS predicates (
  id                   text PRIMARY KEY,
  version              integer NOT NULL DEFAULT 1,
  description          text NOT NULL,
  applies_to           text[] NOT NULL,
  claim_schema         jsonb NOT NULL,
  unit_kind            text,
  period_kind          text,
  confidence_floor     text,
  superseding_policy   text NOT NULL DEFAULT 'auto',
  created_at           timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- Predicates are global metadata; readable by every runtime role.
GRANT SELECT ON predicates TO blitz_app, blitz_api_app;
GRANT INSERT, UPDATE, DELETE ON predicates TO blitz_migrator;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- workspace_facts (the bi-temporal table)
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_facts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_id            uuid NOT NULL REFERENCES workspace_entities(id) ON DELETE CASCADE,
  predicate_id         text NOT NULL REFERENCES predicates(id),
  predicate_version    integer NOT NULL DEFAULT 1,
  claim                jsonb NOT NULL,
  source_id            uuid REFERENCES workspace_sources(id) ON DELETE SET NULL,
  confidence           varchar(10) NOT NULL CHECK (confidence IN ('high','med','low','unknown')),
  valid_from           timestamptz NOT NULL,
  valid_to             timestamptz,
  invalid_at           timestamptz,
  supersedes_fact_id   uuid REFERENCES workspace_facts(id) ON DELETE SET NULL,
  created_by           text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_facts_primary_lookup
  ON workspace_facts(workspace_id, entity_id, predicate_id, valid_from);

--> statement-breakpoint

-- Active-fact partial index: filter on the common query path
-- (workspace_id, entity_id, predicate_id) when knowledge is current.
CREATE INDEX IF NOT EXISTS workspace_facts_active
  ON workspace_facts(workspace_id, entity_id, predicate_id, valid_to)
  WHERE invalid_at IS NULL;

--> statement-breakpoint

ALTER TABLE workspace_facts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_facts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_facts_isolation ON workspace_facts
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

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_facts TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- workspace_assumptions
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_assumptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name            text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  value           jsonb NOT NULL,
  unit            text,
  rationale       text,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workspace_assumptions_unique
  ON workspace_assumptions(workspace_id, name, version);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_assumptions_lookup
  ON workspace_assumptions(workspace_id, name);

--> statement-breakpoint

ALTER TABLE workspace_assumptions ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_assumptions FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_assumptions_isolation ON workspace_assumptions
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

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_assumptions TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- skill_runs (per Phase 1 plan diagnostic §2.8)
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS skill_runs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  moe_run_id            uuid,
  skill_name            text NOT NULL,
  skill_version         text NOT NULL,
  status                varchar(20) NOT NULL CHECK (status IN ('running','completed','refused','errored','aborted')),
  input_json            jsonb,
  output_json           jsonb,
  refusal_json          jsonb,
  error_message         text,
  cost_usd              numeric(10, 6) NOT NULL DEFAULT 0,
  input_tokens          bigint NOT NULL DEFAULT 0,
  output_tokens         bigint NOT NULL DEFAULT 0,
  cache_write_tokens    bigint NOT NULL DEFAULT 0,
  cache_read_tokens     bigint NOT NULL DEFAULT 0,
  duration_ms           integer,
  langfuse_trace_id     text,
  trigger_run_id        text,
  started_at            timestamptz NOT NULL DEFAULT now(),
  completed_at          timestamptz
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS skill_runs_workspace_started_idx
  ON skill_runs(workspace_id, started_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS skill_runs_moe_run_idx
  ON skill_runs(moe_run_id)
  WHERE moe_run_id IS NOT NULL;

--> statement-breakpoint

ALTER TABLE skill_runs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE skill_runs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY skill_runs_isolation ON skill_runs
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

GRANT SELECT, INSERT, UPDATE, DELETE ON skill_runs TO blitz_app, blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- fx_rates (global; daily-keyed; populated by §3.7 + Phase 1.5 cron)
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS fx_rates (
  from_currency   char(3) NOT NULL,
  to_currency     char(3) NOT NULL,
  rate_date       date NOT NULL,
  rate            numeric(20, 10) NOT NULL,
  source          text NOT NULL DEFAULT 'exchangerate.host',
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_currency, to_currency, rate_date)
);

--> statement-breakpoint

GRANT SELECT, INSERT ON fx_rates TO blitz_app, blitz_api_app;
GRANT UPDATE, DELETE ON fx_rates TO blitz_migrator;
