-- Migration 0095: admin_cost_inputs — admin-editable break-even inputs
-- (Sprint 4 / item D, Admin.pdf Goal 2 page 3: "by Type (amortized, per
-- user): Cloud / Fixed / Variable" + "Sales needed to break even" /
-- "Estimated users needed to break even").
--
-- Singleton config row (id = 'singleton'), same shape/posture as
-- moe_admin_config (migration 0054): admin-only, no runtime-role read
-- needed (only the admin Profitability page reads it, via adminDb), so
-- RLS is enabled + forced with NO policy at all (deny-by-default) rather
-- than moe_admin_config's permissive-read variant — nothing here is ever
-- read by an authenticated end-user request.
--
-- Real inference COGS (skill_runs.cost_usd / metered_usage_events) is
-- NEVER estimated here — these three fields are the costs that AREN'T
-- captured by a per-run metering event: cloud infra (Cloud Run/SQL/GCS/
-- egress not attributed to a single run), fixed overhead (tooling,
-- fixed vendor contracts), and a per-user variable estimate (support,
-- ops-per-seat) the founder sets by hand. Defaults to 0/0/0 so an
-- unseeded row changes today's Profitability numbers not at all.

CREATE TABLE IF NOT EXISTS admin_cost_inputs (
  id                          VARCHAR(32) PRIMARY KEY DEFAULT 'singleton',
  monthly_cloud_cost_usd      NUMERIC(14, 2) NOT NULL DEFAULT 0,
  monthly_fixed_cost_usd      NUMERIC(14, 2) NOT NULL DEFAULT 0,
  variable_cost_per_user_usd  NUMERIC(14, 2) NOT NULL DEFAULT 0,
  updated_by_user_id          UUID REFERENCES users(id),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

ALTER TABLE admin_cost_inputs ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE admin_cost_inputs FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: no GRANT to blitz_api_app; only adminDb reads/writes.
