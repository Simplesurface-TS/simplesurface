-- Migration 0114: report_drafts, reports.outline and reports.draft_id — plans made from a brief
-- (free-form engine, slice 3).
--
-- A draft is a plan an analyst is still shaping: the composer's inputs, every version of the plan
-- (the first from the brief, then each update, Shorter, Change the shape, cut, restore and quick
-- pass), and the latest quick pass with its progress. It lives in its own table rather than as a `reports` row because a draft is
-- not a report yet: it has no sections being written, no runs, and may never start one; and it has
-- a history of versions a report never needs. A report started from a draft copies the draft's
-- outline into reports.outline at Go, frozen, so later changes to the draft never change a report
-- already written, and the job loads that outline from the database (report-store.ts) instead of
-- an outline file. reports.outline is null for a report of an outline file (outline_id names it).
--
-- Same admin-only posture as 0112/0113: RLS enabled + forced, NO policy (deny-by-default), no GRANT
-- to blitz_api_app. Only adminDb (blitz_migrator, BYPASSRLS) reads or writes these, from the
-- /admin/plans and /admin/engine-runs routes and the engine-runs job.

CREATE TABLE IF NOT EXISTS report_drafts (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- market | category | country
  report_type           TEXT NOT NULL,
  -- The composer's current inputs: brief, family, must-haves, regions, period, currency.
  request               JSONB NOT NULL,
  -- Every version of the plan, oldest first; the last is the current one.
  versions              JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- The latest quick pass ("What I found") with its progress, or null before one.
  scan                  JSONB,
  -- What planning this draft has cost: its model calls and its quick-pass searches.
  spent_usd             NUMERIC(10, 4) NOT NULL DEFAULT 0,
  created_by_user_id    UUID REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT report_drafts_type_chk CHECK (report_type IN ('market', 'category', 'country')),
  CONSTRAINT report_drafts_spent_chk CHECK (spent_usd >= 0)
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS report_drafts_created_at_idx ON report_drafts (created_at DESC);

--> statement-breakpoint

ALTER TABLE report_drafts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE report_drafts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: no policy, no GRANT to blitz_api_app; only adminDb reads/writes.

ALTER TABLE reports ADD COLUMN IF NOT EXISTS outline JSONB;

--> statement-breakpoint

ALTER TABLE reports ADD COLUMN IF NOT EXISTS draft_id UUID REFERENCES report_drafts(id) ON DELETE SET NULL;
