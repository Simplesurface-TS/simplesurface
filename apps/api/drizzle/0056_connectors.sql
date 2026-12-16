-- Migration 0056: connectors — the "bring your own API" platform (Phase 2).
--
-- A connector is a user-registered HTTP API definition (method + URL /
-- headers / body templates + the user's own secret key) that can be
-- invoked as a `kind='tool'` Expert step via `toolId = connector:<id>`.
-- The generic executor (apps/api/src/lib/connectors/execute.ts) renders
-- the templates against the step's mapped inputs, passes the URL through
-- the SSRF/egress guard, injects the decrypted secret, maps the response
-- to text, and wraps it as untrusted content before it chains into the
-- next step.
--
-- RLS posture (matches moe_experts — migration 0033):
--   - ENABLE + FORCE row-level security.
--   - Single owner policy `connectors_owner_access` gating both USING
--     (read) and WITH CHECK (write) on
--       owner_user_id = app_current_user_id()
--     So a connector is visible + mutable only to its owner; the run
--     executor loads it inside the run's withRLS tx, so a connector
--     step can only ever invoke the run-owner's own connectors.
--
-- Secret-at-rest:
--   - auth_secret_ref holds the AES-256-GCM EncryptedKeyBlob
--     (byok-crypto.ts) of the user's API key. Plaintext NEVER lands
--     here and is NEVER returned by the API (GET redacts to a
--     `hasSecret` boolean). NULL when auth_type='none'.
--
-- Also widens moe_steps.tool_id 40 -> 64 so a `connector:<uuid>` id
-- (`connector:` + 36-char UUID = 46 chars) fits. First-party tool ids
-- (`firecrawl.search`) are well under the old limit; the widen is
-- additive and non-destructive.
--
-- Idempotency (replay discipline): CREATE TABLE / INDEX guarded with
-- IF NOT EXISTS; CREATE POLICY guarded via a pg_policies lookup; the
-- ALTER COLUMN TYPE is a no-op when already varchar(64).

-- ────────────────────────────────────────────────────────────────
-- 1. connectors — per-user HTTP API definitions.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS connectors (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Clerk-managed FK; no DB-side FK to `users`. RLS is the gate.
  owner_user_id               uuid NOT NULL,
  -- Reserved for v2 org-shared connectors; NULL = personal (v1 default).
  org_id                      uuid,
  name                        varchar(60) NOT NULL,
  description                 varchar(280) NOT NULL DEFAULT '',
  method                      varchar(8) NOT NULL DEFAULT 'GET',
  url_template                text NOT NULL,
  headers_template            jsonb NOT NULL DEFAULT '{}'::jsonb,
  body_template               text,
  auth_type                   varchar(16) NOT NULL DEFAULT 'none',
  -- { paramName } for header_key / query_key; NULL for none / bearer.
  auth_config                 jsonb,
  -- AES-256-GCM EncryptedKeyBlob; plaintext NEVER stored. NULL for none.
  auth_secret_ref             jsonb,
  -- Array<{ name, label, description, required }> — declared inputs.
  input_schema                jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- { kind: 'raw' | 'json_field', jsonPath? } — response -> text mapping.
  output_mapping              jsonb NOT NULL DEFAULT '{"kind":"raw"}'::jsonb,
  sends_data_externally_ack   boolean NOT NULL DEFAULT false,
  enabled                     boolean NOT NULL DEFAULT true,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  -- NULL = live; timestamp = soft-deleted. CRUD reads MUST filter.
  deleted_at                  timestamptz,
  CONSTRAINT connectors_method_check
    CHECK (method IN ('GET', 'POST')),
  CONSTRAINT connectors_auth_type_check
    CHECK (auth_type IN ('none', 'bearer', 'header_key', 'query_key'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS connectors_owner_idx
  ON connectors (owner_user_id, deleted_at);

--> statement-breakpoint

ALTER TABLE connectors ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE connectors FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'connectors'
      AND policyname = 'connectors_owner_access'
  ) THEN
    CREATE POLICY connectors_owner_access
      ON connectors
      USING (owner_user_id = app_current_user_id())
      WITH CHECK (owner_user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON connectors TO blitz_api_app;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- 2. moe_steps.tool_id widen 40 -> 64 (fit `connector:<uuid>`).
-- ────────────────────────────────────────────────────────────────

ALTER TABLE moe_steps ALTER COLUMN tool_id TYPE varchar(64);
