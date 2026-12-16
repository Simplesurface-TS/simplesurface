-- ────────────────────────────────────────────────────────────────
-- 0036_moe_studio_tool_steps_zenrows
-- ────────────────────────────────────────────────────────────────
--
-- Two structural changes, both additive — no data backfill:
--
--   1. Widen `user_api_keys.provider` CHECK to admit 'zenrows' as
--      the 7th BYOK provider. ZenRows is a web-scraping API (not an
--      LLM provider) but it lives in the same per-user key store
--      because the storage / encryption / RLS pattern is identical
--      and the Settings page renders all 7 cards in one column.
--
--   2. Extend `moe_steps` to support a TOOL step kind alongside the
--      LLM (default) kind. v1 of the executor was pure-inference per
--      step (`v1 contract` in run-executor.ts). Sprint 36 adds the
--      tool-step primitive — a step that calls a non-LLM tool
--      (currently only `zenrows.scrape`), threads its output into
--      downstream variables, and optionally lands the result on the
--      canvas. The discriminator is the new `kind` column; tool-step
--      configuration lives in the new `tool_id` + `tool_config`
--      columns. LLM steps continue to use the existing model_id +
--      system_prompt + output_type columns and ignore the tool
--      columns; tool steps ignore the LLM-only columns (model_id is
--      filled with a sentinel `tool` value at write time, see
--      handlers.ts).
--
-- Backwards compatibility:
--   - Existing rows get `kind = 'llm'` via the column default. The
--     run executor's existing inference path runs unchanged for them.
--   - Existing rows have NULL `tool_id` and NULL `tool_config`. The
--     CHECK constraint enforces `(kind = 'llm' AND tool_id IS NULL
--     AND tool_config IS NULL) OR (kind = 'tool' AND tool_id IS NOT
--     NULL AND tool_config IS NOT NULL)` so no degenerate row can
--     ever land.
--
-- Out of scope (deferred):
--   - Multi-tool registry. Only `zenrows.scrape` lands here; the
--     `tool_id` column is varchar(40) so adding `firecrawl.scrape`,
--     `exa.search`, etc. is a code-only change.
--   - Cost telemetry per tool call. The cost-calculator stores a
--     point estimate per tool_id; per-call usage capture lives in
--     `moe_step_runs.cost_usd` which is already wide enough.
-- ────────────────────────────────────────────────────────────────

-- 1. Widen user_api_keys.provider CHECK to admit 'zenrows'.
-- ────────────────────────────────────────────────────────────────
ALTER TABLE user_api_keys
  DROP CONSTRAINT IF EXISTS user_api_keys_provider_check;

--> statement-breakpoint

ALTER TABLE user_api_keys
  ADD CONSTRAINT user_api_keys_provider_check
  CHECK (provider IN (
    'anthropic',
    'openai',
    'gemini',
    'groq',
    'fireworks',
    'perplexity',
    'zenrows'
  ));

--> statement-breakpoint

-- 2. Add kind / tool_id / tool_config columns to moe_steps.
-- ────────────────────────────────────────────────────────────────
ALTER TABLE moe_steps
  ADD COLUMN IF NOT EXISTS kind        varchar(8) NOT NULL DEFAULT 'llm',
  ADD COLUMN IF NOT EXISTS tool_id     varchar(40),
  ADD COLUMN IF NOT EXISTS tool_config jsonb;

--> statement-breakpoint

-- Kind CHECK — only the two values we ship in 0036.
ALTER TABLE moe_steps
  DROP CONSTRAINT IF EXISTS moe_steps_kind_check;

--> statement-breakpoint

ALTER TABLE moe_steps
  ADD CONSTRAINT moe_steps_kind_check
  CHECK (kind IN ('llm', 'tool'));

--> statement-breakpoint

-- Shape CHECK — LLM steps have null tool fields; tool steps have
-- non-null tool fields. Prevents accidentally writing a tool step
-- without a tool_id, or an LLM step that carries a stale tool_config
-- from a previous edit.
ALTER TABLE moe_steps
  DROP CONSTRAINT IF EXISTS moe_steps_kind_shape_check;

--> statement-breakpoint

ALTER TABLE moe_steps
  ADD CONSTRAINT moe_steps_kind_shape_check
  CHECK (
    (kind = 'llm'  AND tool_id IS NULL     AND tool_config IS NULL)
    OR
    (kind = 'tool' AND tool_id IS NOT NULL AND tool_config IS NOT NULL)
  );
