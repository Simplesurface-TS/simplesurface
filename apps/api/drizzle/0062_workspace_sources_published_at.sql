-- Migration 0062: workspace_sources.published_at — the source's
-- PUBLICATION date, captured from provider metadata.
--
-- Phase 4 (Web · Sources · Tools · Model selection). The web_search
-- skill path now reads the publish time Firecrawl surfaces in page
-- metadata (Open Graph `og:published_time`, `article:published_time`,
-- JSON-LD `datePublished`, or the flattened `publishedTime`) and
-- persists it here; the Moe chat path captures Tavily's `publishedDate`
-- into the analogous moe_sources.published_at column (which already
-- existed but was always NULL).
--
-- NULL is the common case — most pages carry no parseable publish date,
-- and non-web sources (pdf_region / user_input / extracted_table) never
-- have one. The Sources pane surfaces it ("Published <date>"). Recency-
-- weighting lives in the GROUNDING path — the model receives published_at
-- on every web_search result so it can weigh/caveat stale evidence — NOT
-- in the library list sort (whose saved_at/created_at order is preserved).
--
-- This is the HONEST freshness signal. Phase 4 deliberately does NOT add
-- a fabricated composite "quality score" column — that would repeat the
-- cosmetic, uncalibrated-confidence defect this rebuild exists to kill.
-- The source domain is the transparent authority signal; the skeptical
-- analyst is the credibility judge. Full E-E-A-T scoring, if ever, needs
-- a calibrated classifier + an external reputation source (Phase 5+).

ALTER TABLE workspace_sources
  ADD COLUMN published_at TIMESTAMPTZ;
