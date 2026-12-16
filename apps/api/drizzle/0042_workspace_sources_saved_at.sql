-- Migration 0042: workspace_sources.saved_at — analyst's "keep this
-- in my library" pin.
--
-- Phase 1 of the sources workflow. Pre-fix every workspace_sources
-- row was treated equally: research-skill ingests, manual provenance
-- inserts, demo-fixture seeds, all sitting in the same flat list with
-- no way for the analyst to distinguish "ephemeral; Moe pulled this
-- during a run I won't revisit" from "I want this in my source
-- library forever."
--
-- The schema reflects that with a single nullable timestamp:
--   - saved_at IS NULL  → ephemeral, eligible for GC after 30 days
--                          if the parent run is also stale.
--   - saved_at IS NOT NULL → pinned to the workspace library. The
--                          workspace tree's Sources group lists these.
--
-- We picked "saved_at TIMESTAMPTZ" over a boolean "saved" so the
-- list view can sort the library by pin-recency without a join,
-- and so the audit story is "user pinned this at T" rather than
-- "user pinned this (unknown when)."
--
-- GC posture:
--   The 30-day ephemeral sweep runs as a scheduled job (cron, added
--   in a follow-up). It deletes rows where:
--     saved_at IS NULL
--     AND created_at < NOW() - INTERVAL '30 days'
--     AND id NOT IN (
--       SELECT source_id FROM workspace_facts WHERE source_id IS NOT NULL
--     )
--   The fact-reference check protects sources still cited by facts
--   the analyst kept — we don't strand citations. Saved sources are
--   never auto-deleted; an explicit unsave (PATCH saved_at = NULL)
--   moves them back into the ephemeral pool for the next sweep.
--
-- RLS posture:
--   workspace_sources already has the workspace-scoped read/write
--   policies that gate on workspace membership. Adding a column
--   doesn't change that surface; the existing policies continue
--   to apply to the new column.

ALTER TABLE workspace_sources
  ADD COLUMN saved_at TIMESTAMPTZ;

--> statement-breakpoint

-- Composite index on (workspace_id, saved_at DESC NULLS LAST). The
-- two read shapes the route hits:
--
--   1. "List my library" — `WHERE workspace_id = $1 AND saved_at IS
--      NOT NULL ORDER BY saved_at DESC`. Hits the prefix of the
--      index directly; NULLS LAST keeps the saved rows clustered at
--      the front for forward scans.
--
--   2. "Find ephemeral rows due for GC" — `WHERE saved_at IS NULL
--      AND created_at < $cutoff`. The sweep is a periodic batch job;
--      a partial-on-NULL index would be tighter but at the cost of
--      a second structure. The composite is good enough for both
--      paths at our row counts; we'll revisit if the GC sweep
--      starts dominating.
CREATE INDEX workspace_sources_saved_idx
  ON workspace_sources (workspace_id, saved_at DESC NULLS LAST);
