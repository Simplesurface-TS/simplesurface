-- Migration 0054: Moe control plane (admin) — moe_admin_config + moe_models.
--
-- First slice of the admin cockpit for the data-driven Moe engine. The
-- locked direction is to promote the DB-driven "Moe Studio" engine
-- (moe_experts / moe_steps) to be THE conversational engine and manage
-- it from an admin surface instead of editing hardcoded TS + redeploying.
--
--   1. moe_admin_config — singleton platform config (one row, id =
--      'singleton'): the conversational default/greeting message, the
--      global default model id, and the `conversational_engine` toggle
--      that will (in a later phase) flip chat from the hardcoded
--      code-skills path to the data-driven experts path. Every field
--      has a code-level fallback so an unseeded table changes nothing.
--   2. moe_models — admin-managed DELTAS over the hardcoded
--      MODEL_REGISTRY (apps/api/src/lib/model-registry.ts), keyed by
--      model_id. Lets an admin enable/disable a model + set the global
--      default + reorder WITHOUT a deploy. Deliberately stores ONLY the
--      admin-authoritative fields — NOT the catalog (pricing /
--      capabilities / provider). MODEL_REGISTRY stays the single source
--      of truth for the catalog (the provider client + accurate pricing
--      are code anyway); the admin API joins the two at read time. This
--      avoids a second, drift-prone copy of pricing.
--
-- Both are GLOBAL platform config: written only via adminDb
-- (requirePlatformAdmin), read by the runtime role. RLS is enabled with
-- a permissive read policy (the config is identical for every tenant —
-- nothing tenant-sensitive to scope) and no write policy, so the
-- runtime role can read but only adminDb can mutate. Mirrors the
-- org_seat_caps pattern (migration 0053).

CREATE TABLE moe_admin_config (
  id VARCHAR(32) PRIMARY KEY DEFAULT 'singleton',
  default_message TEXT,
  default_model_id TEXT,
  conversational_engine TEXT NOT NULL DEFAULT 'skills',
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- Admin DELTAS only — catalog (provider / pricing / capabilities) lives
-- in MODEL_REGISTRY (TS) and is joined in at read time.
CREATE TABLE moe_models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  updated_by_user_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE UNIQUE INDEX moe_models_model_id_uidx ON moe_models (model_id);

--> statement-breakpoint

-- At most one model may be the global default (partial unique index over
-- the single TRUE value — many FALSE rows allowed, only one TRUE).
CREATE UNIQUE INDEX moe_models_single_default_uidx ON moe_models (is_default) WHERE is_default = TRUE;

--> statement-breakpoint

-- RLS: global config — runtime role may READ (default-model resolution,
-- model catalog); writes are admin-only via adminDb (BYPASSRLS), so no
-- INSERT/UPDATE/DELETE policy for the runtime role.
ALTER TABLE moe_admin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE moe_admin_config FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE moe_models FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY moe_admin_config_select ON moe_admin_config FOR SELECT USING (TRUE);

--> statement-breakpoint

CREATE POLICY moe_models_select ON moe_models FOR SELECT USING (TRUE);

--> statement-breakpoint

GRANT SELECT ON moe_admin_config TO blitz_api_app;

--> statement-breakpoint

GRANT SELECT ON moe_models TO blitz_api_app;
