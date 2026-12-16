-- Migration 0121: the tier a Moe chat runs on, on the run row and on the file jobs made from it.
--
-- moe_runs.tier: "casual" | "serious" (apps/api/src/moe-next/models.ts TIERS): which set of models and research
--   budgets every turn of the chat uses. Set when the chat starts (an admin or the bench may send it on the turn, else
--   MOE_TIER, else casual) and kept for the life of the chat. Existing rows are casual, what they ran on.
-- file_jobs.tier: copied from the chat when the offer is made, so the Excel and slide makers run on the model set
--   the chat ran on even if the chat's tier is read later. Existing rows are casual.
--
-- moe_bench_results.tier: the tier the graded turn ran on, read from its run when the turn is graded, so a result keeps
--   the tier it was measured on. Existing rows are casual.
--
-- Not an enum or a CHECK: the tier list is code's (a third tier is a code change, never a migration), and an unknown
-- value read back is treated as casual. Idempotency: ADD COLUMN IF NOT EXISTS.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'casual';

--> statement-breakpoint

ALTER TABLE file_jobs ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'casual';

--> statement-breakpoint

ALTER TABLE moe_bench_results ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'casual';
