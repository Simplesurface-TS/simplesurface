-- Migration 0091: fix the one-live-plan-per-run unique index predicate (C12).
--
-- moe_run_plans_run_live_uidx (0087) was created WHERE status <> 'abandoned',
-- so a COMPLETED plan still occupied the unique slot for its run. A later
-- heavy ask in the SAME conversation (run) would bill a recon pass, then fail
-- to insert its fresh proposal on a unique-constraint violation — surfacing to
-- the analyst as "couldn't structure a plan," after already charging them.
--
-- A completed plan is not live. Align the index predicate with the app's
-- LIVE_PLAN_STATUSES (scoping-persistence.ts: proposed | executing | paused)
-- so only a genuinely live plan blocks a new proposal; completed and abandoned
-- plans both step aside, and the next heavy ask can re-scope cleanly.
--
-- Safe to narrow: the old predicate already permitted at most one non-abandoned
-- plan per run, so no existing row can violate the tighter predicate.
-- Idempotent: DROP IF EXISTS + CREATE UNIQUE INDEX IF NOT EXISTS.

DROP INDEX IF EXISTS moe_run_plans_run_live_uidx;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_run_plans_run_live_uidx
  ON moe_run_plans (run_id)
  WHERE status IN ('proposed', 'executing', 'paused');
