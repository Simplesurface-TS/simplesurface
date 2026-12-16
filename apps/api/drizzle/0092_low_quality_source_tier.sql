-- F2 — low-quality source tier.
--
-- The stricter sibling of soft-deny (0088). Where a 'soft_deny' aggregator
-- stays in the model's context (usable to reason / triangulate, never cited), a
-- 'low_quality' domain — obvious junk like social UGC / content farms — is
-- DROPPED from web_search results entirely, so it never reaches the model, the
-- citation list, or the search budget.
--
-- Reuses the existing source_domain_tiers registry + the text quality_tier
-- column — no schema change. Enforcement ships behind MOE_LOW_QUALITY_FILTER;
-- this seeding is inert metadata until that flag flips.
--
-- Seeded conservatively — unambiguous non-authoritative social UGC only, so the
-- filter can't drop a legitimate research source. Admin-editable afterward via
-- source_domain_tiers (no deploy to add/remove).

INSERT INTO source_domain_tiers (domain, tier, notes) VALUES
  ('facebook.com', 'low_quality', 'Social UGC — not an authoritative research source'),
  ('instagram.com', 'low_quality', 'Social UGC — not an authoritative research source'),
  ('pinterest.com', 'low_quality', 'Social UGC — not an authoritative research source'),
  ('tiktok.com', 'low_quality', 'Social UGC — not an authoritative research source')
ON CONFLICT (domain) DO NOTHING;
