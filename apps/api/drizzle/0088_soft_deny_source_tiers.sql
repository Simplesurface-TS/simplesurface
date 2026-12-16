-- Redesign PR-9 — soft-deny source tier.
--
-- Market-research-firm aggregators are usable to reason / triangulate but must
-- NEVER appear in an analyst's cited sources (a primary source always trumps).
-- This adds a per-source quality tier + a GLOBAL, admin-editable domain
-- registry so the deny list can be tuned without a deploy.
--
--   quality_tier ('standard' | 'soft_deny') on moe_sources + workspace_sources
--   source_domain_tiers (domain suffix → tier), seeded with the known MR firms
--
-- The enforcement (cite drops soft-denied ids from moe_citations; the model
-- still reads their content) ships behind MOE_SOFT_DENY — the tier STAMPING
-- here is inert metadata until that flag flips (PR-12).

ALTER TABLE moe_sources ADD COLUMN IF NOT EXISTS quality_tier text NOT NULL DEFAULT 'standard';

--> statement-breakpoint

ALTER TABLE workspace_sources ADD COLUMN IF NOT EXISTS quality_tier text NOT NULL DEFAULT 'standard';

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS source_domain_tiers (
  domain text PRIMARY KEY,
  tier text NOT NULL DEFAULT 'soft_deny',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- Seed the known secondary market-research aggregators. Suffix-matched, so a
-- registrable domain covers its subdomains (www.*, blog.*). Admin-editable
-- afterward via the admin surface (no deploy to add/remove).
INSERT INTO source_domain_tiers (domain, tier, notes) VALUES
  ('grandviewresearch.com', 'soft_deny', 'MR firm — Grand View Research'),
  ('mordorintelligence.com', 'soft_deny', 'MR firm — Mordor Intelligence'),
  ('marketsandmarkets.com', 'soft_deny', 'MR firm — MarketsandMarkets'),
  ('fortunebusinessinsights.com', 'soft_deny', 'MR firm — Fortune Business Insights'),
  ('factmr.com', 'soft_deny', 'MR firm — Fact.MR'),
  ('researchandmarkets.com', 'soft_deny', 'MR firm — Research and Markets'),
  ('precedenceresearch.com', 'soft_deny', 'MR firm — Precedence Research'),
  ('gminsights.com', 'soft_deny', 'MR firm — Global Market Insights'),
  ('alliedmarketresearch.com', 'soft_deny', 'MR firm — Allied Market Research'),
  ('imarcgroup.com', 'soft_deny', 'MR firm — IMARC Group'),
  ('marketresearchfuture.com', 'soft_deny', 'MR firm — Market Research Future'),
  ('futuremarketinsights.com', 'soft_deny', 'MR firm — Future Market Insights'),
  ('technavio.com', 'soft_deny', 'MR firm — Technavio'),
  ('verifiedmarketresearch.com', 'soft_deny', 'MR firm — Verified Market Research'),
  ('coherentmarketinsights.com', 'soft_deny', 'MR firm — Coherent Market Insights'),
  ('transparencymarketresearch.com', 'soft_deny', 'MR firm — Transparency Market Research'),
  ('polarismarketresearch.com', 'soft_deny', 'MR firm — Polaris Market Research'),
  ('marketdataforecast.com', 'soft_deny', 'MR firm — Market Data Forecast'),
  ('straitsresearch.com', 'soft_deny', 'MR firm — Straits Research'),
  ('sphericalinsights.com', 'soft_deny', 'MR firm — Spherical Insights')
ON CONFLICT (domain) DO NOTHING;

--> statement-breakpoint

ALTER TABLE source_domain_tiers ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE source_domain_tiers FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Global reference data: every app session may read it (the classifier loads
-- it per run). Writes go through the admin surface on the BYPASSRLS handle.
CREATE POLICY source_domain_tiers_select ON source_domain_tiers
  FOR SELECT TO blitz_app, blitz_api_app
  USING (true);

--> statement-breakpoint

GRANT SELECT ON source_domain_tiers TO blitz_app, blitz_api_app;
