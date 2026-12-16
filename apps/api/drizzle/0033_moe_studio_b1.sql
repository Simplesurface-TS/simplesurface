-- Migration 0033: Moe Studio v1 Phase B1 — Experts / Steps / Runs / BYOK / demo.
--
-- First backend track of Moe Studio v1. Lands the foundational schema
-- for analyst-authored Experts (named multi-step LLM workflows) plus
-- the per-user BYOK key store and demo-allowance ledger.
--
-- Tables introduced:
--   1. moe_experts            — Expert definitions (per-user; soft-delete)
--   2. moe_expert_variables   — variable slots; cascade from expert
--   3. moe_steps              — workflow steps; cascade from expert
--   4. moe_runs_v2            — workflow run (note `_v2` — disambiguates
--                               from the pre-existing chat-runs `moe_runs`
--                               in apps/api/src/db/schema.ts). expert_id
--                               is FK-only (no cascade); runs survive
--                               expert hard-delete via the JSONB snapshot.
--   5. moe_step_runs          — per-step execution row; cascade from run
--   6. user_api_keys          — per-user BYOK key store; encrypted_key
--                               is jsonb (not bytea) to accommodate both
--                               single-key strings and Gemini service-
--                               account JSON blobs.
--   7. user_demo_allowance    — per-user demo Run ledger
--
-- RLS posture:
--   - All 7 tables ENABLE + FORCE row-level security.
--   - Per-user tables (`moe_experts`, `user_api_keys`,
--     `user_demo_allowance`) gate on the owning user_id column
--     vs. `app_current_user_id()`. Pattern matches Sprint 16.8 +
--     migration 0032 (images_isolation) but rewritten for user-scope
--     instead of workspace-scope.
--   - Child tables (`moe_expert_variables`, `moe_steps`, `moe_runs_v2`,
--     `moe_step_runs`) inherit access via EXISTS on the parent table.
--     The parent's policy chains down to `app_current_user_id()` so
--     each child needs only one EXISTS hop.
--
-- Idempotency (Sprint 14 B1 replay discipline):
--   - CREATE TABLE / INDEX / POLICY are all guarded with
--     `IF NOT EXISTS` (or pg_policies / pg_constraint lookups
--     where IF NOT EXISTS isn't supported for that statement form).
--   - Re-running on a caught-up DB is a no-op.
--
-- Privileges:
--   - Tables created by `blitz_migrator` inherit GRANTs to
--     `blitz_api_app` via the ALTER DEFAULT PRIVILEGES from
--     migration 0021. Explicit `GRANT` blocks below cover the
--     fresh-DB-replay edge case where the default-privileges row
--     hasn't been materialised yet.
--
-- What's NOT in this migration:
--   - KMS envelope encryption for user_api_keys.encrypted_key (Phase B4).
--   - resolveProviderKey() / store=false guardrail (Phase B5).
--   - Pricing table + tokenizer (Phase B2).
--   - CRUD route handlers (Phase B3).

-- ────────────────────────────────────────────────────────────────
-- 1. moe_experts — analyst-authored Expert definitions.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS moe_experts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Clerk-managed FK; no DB-side FK to `users` because the knowledge
  -- package must not reach into the apps/api schema. RLS is the gate.
  owner_user_id         uuid NOT NULL,
  -- Reserved for v2 workspace-scoped Experts; NULL = personal (v1 default).
  workspace_id          uuid,
  name                  varchar(60) NOT NULL,
  description           varchar(140) NOT NULL DEFAULT '',
  persona_blurb         text NOT NULL DEFAULT '',
  -- NUMERIC(10,6) for millicent precision; default '0' (string form
  -- per Drizzle's numeric serialization).
  estimated_cost_usd    numeric(10,6) NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  -- NULL = live; timestamp = soft-deleted. CRUD reads MUST filter.
  deleted_at            timestamptz
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_experts_owner_idx
  ON moe_experts (owner_user_id, deleted_at);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_experts_workspace_idx
  ON moe_experts (workspace_id);

--> statement-breakpoint

ALTER TABLE moe_experts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_experts FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_experts'
      AND policyname = 'moe_experts_owner_access'
  ) THEN
    CREATE POLICY moe_experts_owner_access
      ON moe_experts
      USING (owner_user_id = app_current_user_id())
      WITH CHECK (owner_user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_experts TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 2. moe_expert_variables — named variable slots per Expert.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS moe_expert_variables (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expert_id       uuid NOT NULL REFERENCES moe_experts(id) ON DELETE CASCADE,
  name            varchar(64) NOT NULL,
  label           varchar(120) NOT NULL,
  description     text NOT NULL DEFAULT '',
  -- CHECK gate documents the v1 type set at the DB layer; route
  -- handlers (Zod) + Drizzle types are the other two defense layers.
  type            varchar(20) NOT NULL,
  required        boolean NOT NULL DEFAULT true,
  default_value   text,
  order_index     integer NOT NULL DEFAULT 0,
  CONSTRAINT moe_expert_variables_type_check
    CHECK (type IN ('text', 'long_text', 'url', 'number'))
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_expert_variables_name_unique
  ON moe_expert_variables (expert_id, name);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_expert_variables_expert_idx
  ON moe_expert_variables (expert_id, order_index);

--> statement-breakpoint

ALTER TABLE moe_expert_variables ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_expert_variables FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_expert_variables'
      AND policyname = 'moe_expert_variables_isolation'
  ) THEN
    CREATE POLICY moe_expert_variables_isolation
      ON moe_expert_variables
      USING (
        EXISTS (
          SELECT 1 FROM moe_experts e
          WHERE e.id = moe_expert_variables.expert_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM moe_experts e
          WHERE e.id = moe_expert_variables.expert_id
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_expert_variables TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 3. moe_steps — ordered workflow steps per Expert.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS moe_steps (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expert_id           uuid NOT NULL REFERENCES moe_experts(id) ON DELETE CASCADE,
  order_index         integer NOT NULL,
  name                varchar(120) NOT NULL DEFAULT '',
  system_prompt       text NOT NULL DEFAULT '',
  -- Provider/model id, free-text at the DB layer; runtime router (B5)
  -- validates against the provider allowlist.
  model_id            varchar(120) NOT NULL,
  output_type         varchar(20) NOT NULL,
  output_schema       jsonb,
  -- Array of `{ kind: "chat" | "canvas_block" | "doc_insert" }` records.
  output_actions      jsonb NOT NULL DEFAULT '[]'::jsonb,
  max_output_tokens   integer NOT NULL DEFAULT 4096,
  CONSTRAINT moe_steps_output_type_check
    CHECK (output_type IN ('text', 'markdown', 'table', 'json'))
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_steps_order_unique
  ON moe_steps (expert_id, order_index);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_steps_expert_idx
  ON moe_steps (expert_id);

--> statement-breakpoint

ALTER TABLE moe_steps ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_steps FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_steps'
      AND policyname = 'moe_steps_isolation'
  ) THEN
    CREATE POLICY moe_steps_isolation
      ON moe_steps
      USING (
        EXISTS (
          SELECT 1 FROM moe_experts e
          WHERE e.id = moe_steps.expert_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM moe_experts e
          WHERE e.id = moe_steps.expert_id
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_steps TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 4. moe_runs_v2 — workflow runs (NOT chat runs).
--
-- The `_v2` suffix is permanent — we are NOT renaming the existing
-- `moe_runs` table (apps/api/src/db/schema.ts), which logs chat
-- conversations. Studio Runs and chat Runs have different shapes
-- (workflow vs conversation) and different access patterns
-- (history-by-expert vs sessions-by-workspace).
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS moe_runs_v2 (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NO cascade — runs are durable history; if the Expert is hard-
  -- deleted, runs remain queryable via the JSONB snapshot.
  expert_id                 uuid NOT NULL REFERENCES moe_experts(id),
  expert_version_snapshot   jsonb NOT NULL,
  workspace_id              uuid NOT NULL,
  user_id                   uuid NOT NULL,
  variable_values           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status                    varchar(20) NOT NULL DEFAULT 'pending',
  started_at                timestamptz NOT NULL DEFAULT now(),
  finished_at               timestamptz,
  total_cost_usd            numeric(10,6) NOT NULL DEFAULT 0,
  total_tokens_input        integer NOT NULL DEFAULT 0,
  total_tokens_output       integer NOT NULL DEFAULT 0,
  failure_reason            text,
  CONSTRAINT moe_runs_v2_status_check
    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled'))
);

--> statement-breakpoint

-- Run-history hot path: "show me the last N runs for this Expert,
-- newest first". DESC sort uses backward scan.
CREATE INDEX IF NOT EXISTS moe_runs_v2_expert_started_idx
  ON moe_runs_v2 (expert_id, started_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_runs_v2_user_started_idx
  ON moe_runs_v2 (user_id, started_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_runs_v2_workspace_started_idx
  ON moe_runs_v2 (workspace_id, started_at DESC);

--> statement-breakpoint

ALTER TABLE moe_runs_v2 ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_runs_v2 FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

-- Runs are tied to a user_id (not to a workspace_member). v1 is
-- single-owner Experts, so the run owner is the only one who can
-- see their runs. v2 will widen this when workspace-scoped Experts
-- land (e.g. "anyone in the workspace can see runs of a workspace
-- Expert"); for now the simple gate is correct.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_runs_v2'
      AND policyname = 'moe_runs_v2_user_access'
  ) THEN
    CREATE POLICY moe_runs_v2_user_access
      ON moe_runs_v2
      USING (user_id = app_current_user_id())
      WITH CHECK (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_runs_v2 TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 5. moe_step_runs — per-step execution rows.
--
-- step_id_snapshot is opaque varchar (NOT a FK) — the source step
-- in moe_steps may be edited or deleted between run-start and
-- query time. Same rationale as the JSONB snapshot on moe_runs_v2.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS moe_step_runs (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id                  uuid NOT NULL REFERENCES moe_runs_v2(id) ON DELETE CASCADE,
  step_id_snapshot        varchar(36) NOT NULL,
  order_index             integer NOT NULL,
  status                  varchar(20) NOT NULL DEFAULT 'pending',
  input_prompt_rendered   text NOT NULL DEFAULT '',
  output                  text NOT NULL DEFAULT '',
  output_artifact_ids     text[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  model_id                varchar(120) NOT NULL,
  tokens_input            integer NOT NULL DEFAULT 0,
  tokens_output           integer NOT NULL DEFAULT 0,
  cost_usd                numeric(10,6) NOT NULL DEFAULT 0,
  started_at              timestamptz,
  finished_at             timestamptz,
  error_message           text,
  CONSTRAINT moe_step_runs_status_check
    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'skipped'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_step_runs_run_order_idx
  ON moe_step_runs (run_id, order_index);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_step_runs_run_idx
  ON moe_step_runs (run_id);

--> statement-breakpoint

ALTER TABLE moe_step_runs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_step_runs FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

-- Chain: moe_step_runs.policy → EXISTS on moe_runs_v2 →
-- moe_runs_v2.policy → user_id = app_current_user_id().
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_step_runs'
      AND policyname = 'moe_step_runs_isolation'
  ) THEN
    CREATE POLICY moe_step_runs_isolation
      ON moe_step_runs
      USING (
        EXISTS (
          SELECT 1 FROM moe_runs_v2 r
          WHERE r.id = moe_step_runs.run_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM moe_runs_v2 r
          WHERE r.id = moe_step_runs.run_id
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_step_runs TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 6. user_api_keys — per-user BYOK key store.
--
-- encrypted_key is JSONB (not bytea) so the column can accommodate
-- two payload shapes:
--   - single-string keys: `{ "key": "sk-..." }` for Anthropic / OpenAI
--     / Groq / Fireworks / Perplexity.
--   - service-account JSON blobs: the full Vertex AI SA wrapped in
--     the same envelope shape (Gemini path).
--
-- The KMS envelope itself is added in Phase B4; v1 of this column
-- just needs to accommodate either shape so B4 isn't blocked by a
-- column-type migration.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS user_api_keys (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL,
  -- CHECK gate documents the v1.1 provider set at the DB layer.
  provider            varchar(20) NOT NULL,
  -- JSONB ciphertext + envelope metadata. Plaintext NEVER lands here.
  encrypted_key       jsonb NOT NULL,
  validated_at        timestamptz,
  validation_error    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_api_keys_provider_check
    CHECK (provider IN ('anthropic', 'openai', 'gemini', 'groq', 'fireworks', 'perplexity'))
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS user_api_keys_user_provider_unique
  ON user_api_keys (user_id, provider);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS user_api_keys_user_idx
  ON user_api_keys (user_id);

--> statement-breakpoint

ALTER TABLE user_api_keys ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE user_api_keys FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_api_keys'
      AND policyname = 'user_api_keys_owner_access'
  ) THEN
    CREATE POLICY user_api_keys_owner_access
      ON user_api_keys
      USING (user_id = app_current_user_id())
      WITH CHECK (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON user_api_keys TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- 7. user_demo_allowance — per-user demo Run ledger.
--
-- One row per user (PK = user_id), lazily created at first demo Run.
-- Defaults: 10 demo Runs total, $0.50 cost cap per Run. Both columns
-- are mutable so an admin path can grant headroom without a schema
-- change.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS user_demo_allowance (
  user_id                 uuid PRIMARY KEY,
  demo_runs_remaining     integer NOT NULL DEFAULT 10,
  demo_runs_total         integer NOT NULL DEFAULT 10,
  -- NUMERIC(6,4) accommodates values up to 99.9999 USD with 4 decimal
  -- precision — plenty for a per-run cap that's measured in cents.
  demo_cap_per_run_usd    numeric(6,4) NOT NULL DEFAULT 0.5,
  first_demo_run_at       timestamptz,
  last_demo_run_at        timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

ALTER TABLE user_demo_allowance ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE user_demo_allowance FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_demo_allowance'
      AND policyname = 'user_demo_allowance_owner_access'
  ) THEN
    CREATE POLICY user_demo_allowance_owner_access
      ON user_demo_allowance
      USING (user_id = app_current_user_id())
      WITH CHECK (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON user_demo_allowance TO blitz_api_app;
