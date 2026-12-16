-- Migration 0070: drop dead DB objects surfaced by the Phase 9 flotsam sweep.
--
-- Four objects, all confirmed to have ZERO live readers/writers anywhere in
-- the monorepo (schema defs + re-exports + comments only). This is the
-- append-only-history reason a NEW migration is required rather than editing
-- the historical CREATE migrations (0024/0025/0030/0033) in place.
--
--   1. user_demo_allowance (table, created in 0033) — the per-user demo-Run
--      ledger. The entire demo-metering stack was retired in Phase 7 / Inc
--      7.1; nothing reads or writes this table. The admin user-detail page's
--      `demoAllowance` field was already dead (the /admin/users/:id route
--      never returned it).
--
--   2. fx_rates (table, created in 0024) — the "global FX cache" target for a
--      never-built Phase-1.5 cron warmer. Currency normalization
--      (packages/knowledge/src/units/currency.ts) is in-memory ONLY (a
--      process-local Map via currency-fx-cache.ts); no code path ever
--      SELECT/INSERT/UPDATEs this table.
--
--   3. skill_runs.canvas_block_id (column, created in 0030) — the Sprint-18.1
--      "trust contract" canvas-block mapping. Its sole writer
--      (repository.setSkillRunCanvasBlockId) had zero callers and there is no
--      reader (no PATCH /skill-runs/:id/canvas-block-id route, no SELECT of
--      the column). 0030 also created a partial index on it.
--
--   4. workspace_facts.embedding (column, created in 0025) — a dormant
--      pgvector(1536) column for a Sprint-17 eval feature that was never
--      built (no generation worker, no index, no read paths). Dropping it
--      also retires the schema's sole `vector` customType consumer.
--
-- Greenfield rebuild = no rows exist, so DROP is data-safe. IF EXISTS keeps
-- the migration idempotent / re-runnable.

DROP TABLE IF EXISTS user_demo_allowance;
DROP TABLE IF EXISTS fx_rates;

-- 0030's partial index is auto-dropped with the column, but DROP it
-- explicitly first for clarity + idempotency.
DROP INDEX IF EXISTS skill_runs_canvas_block_idx;
ALTER TABLE skill_runs DROP COLUMN IF EXISTS canvas_block_id;

ALTER TABLE workspace_facts DROP COLUMN IF EXISTS embedding;
