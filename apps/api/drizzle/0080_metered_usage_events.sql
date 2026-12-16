-- Migration 0080: canonical metered usage events + Moe credit settlement.
--
-- Internal provider cost is stored in USD. Customer-facing spend stays in
-- credits: each event snapshots the billing policy used at the time of
-- settlement (margin_pct and credit_value_usd), then successful billable Moe
-- runs are debited exactly once through credit_ledger.

--> statement-breakpoint

ALTER TABLE credit_ledger
  ADD COLUMN IF NOT EXISTS moe_run_id uuid REFERENCES moe_runs(id) ON DELETE SET NULL;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_moe_run_debit_uidx
  ON credit_ledger (moe_run_id)
  WHERE kind = 'debit' AND moe_run_id IS NOT NULL;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS credit_ledger_moe_run_idx
  ON credit_ledger (moe_run_id)
  WHERE moe_run_id IS NOT NULL;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS billing_settings (
  key text PRIMARY KEY DEFAULT 'default',
  margin_pct numeric(7, 4) NOT NULL DEFAULT 20.0000,
  credit_value_usd numeric(14, 6) NOT NULL DEFAULT 0.055556,
  enforcement_mode text NOT NULL DEFAULT 'warn',
  free_domains text[] NOT NULL DEFAULT ARRAY['simplesurface.ai'],
  provider_price_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_settings_key_default_chk CHECK (key = 'default'),
  CONSTRAINT billing_settings_enforcement_mode_chk CHECK (enforcement_mode IN ('off', 'warn', 'enforce'))
);

--> statement-breakpoint

INSERT INTO billing_settings (key)
VALUES ('default')
ON CONFLICT (key) DO NOTHING;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS metered_usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  org_id uuid REFERENCES orgs(id) ON DELETE SET NULL,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  account_id uuid REFERENCES credit_accounts(id) ON DELETE SET NULL,
  moe_run_id uuid REFERENCES moe_runs(id) ON DELETE SET NULL,
  legacy_skill_run_id uuid,
  provider text NOT NULL,
  model text,
  tool text,
  operation text NOT NULL,
  units jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_cost_usd numeric(14, 6) NOT NULL DEFAULT 0,
  customer_cost_usd numeric(14, 6) NOT NULL DEFAULT 0,
  credits_charged integer NOT NULL DEFAULT 0,
  margin_pct numeric(7, 4) NOT NULL,
  credit_value_usd numeric(14, 6) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  billable boolean NOT NULL DEFAULT true,
  free_reason text,
  settled_ledger_id uuid REFERENCES credit_ledger(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metered_usage_events_status_chk CHECK (status IN ('pending', 'succeeded', 'failed', 'aborted')),
  CONSTRAINT metered_usage_events_provider_cost_chk CHECK (provider_cost_usd >= 0),
  CONSTRAINT metered_usage_events_customer_cost_chk CHECK (customer_cost_usd >= 0),
  CONSTRAINT metered_usage_events_credits_chk CHECK (credits_charged >= 0)
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS metered_usage_events_idempotency_uidx
  ON metered_usage_events (idempotency_key);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_created_idx
  ON metered_usage_events (created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_user_created_idx
  ON metered_usage_events (user_id, created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_org_created_idx
  ON metered_usage_events (org_id, created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_workspace_created_idx
  ON metered_usage_events (workspace_id, created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_moe_run_idx
  ON metered_usage_events (moe_run_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_provider_created_idx
  ON metered_usage_events (provider, operation, created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS metered_usage_events_unsettled_idx
  ON metered_usage_events (billable, settled_ledger_id)
  WHERE billable = true AND settled_ledger_id IS NULL;

--> statement-breakpoint

ALTER TABLE billing_settings ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE billing_settings FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE metered_usage_events ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE metered_usage_events FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY billing_settings_select ON billing_settings
  FOR SELECT TO blitz_api_app
  USING (true);

--> statement-breakpoint

CREATE POLICY metered_usage_events_select ON metered_usage_events
  FOR SELECT TO blitz_api_app
  USING (user_id = app_current_user_id());

--> statement-breakpoint

CREATE POLICY metered_usage_events_insert ON metered_usage_events
  FOR INSERT TO blitz_api_app
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

CREATE POLICY metered_usage_events_update ON metered_usage_events
  FOR UPDATE TO blitz_api_app
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT ON billing_settings TO blitz_api_app;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON metered_usage_events TO blitz_api_app;
