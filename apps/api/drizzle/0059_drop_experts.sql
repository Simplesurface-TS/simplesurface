-- Migration 0059: drop the legacy "Experts" (multi-step workflow) tables.
--
-- PR-D retires the Experts pipeline from the monorepo. The five tables
-- below backed analyst-authored multi-step LLM workflows + their runs;
-- the unit of customization is now the conversational Agent (agents
-- table, migration 0057). No other surface reads these tables anymore
-- (the Experts routes, run-executor, official-experts seed, engine-parity
-- evals, workflow-runner, and Studio My-Experts UI all removed in PR-D).
--
-- Dropped child → parent so FK constraints never block a drop:
--   moe_step_runs  → moe_runs_v2  (run_id FK, ON DELETE CASCADE)
--   moe_runs_v2    → moe_experts  (expert_id FK, no cascade)
--   moe_steps      → moe_experts  (expert_id FK, ON DELETE CASCADE)
--   moe_expert_variables → moe_experts (expert_id FK, ON DELETE CASCADE)
--   moe_experts    (parent)
--
-- CASCADE on each DROP also clears the table's own indexes + RLS policies.
-- IF EXISTS keeps the migration idempotent / re-runnable.

DROP TABLE IF EXISTS moe_step_runs CASCADE;
DROP TABLE IF EXISTS moe_runs_v2 CASCADE;
DROP TABLE IF EXISTS moe_steps CASCADE;
DROP TABLE IF EXISTS moe_expert_variables CASCADE;
DROP TABLE IF EXISTS moe_experts CASCADE;
