-- ────────────────────────────────────────────────────────────────
-- 0060_drop_zenrows_byok_provider
-- ────────────────────────────────────────────────────────────────
--
-- Remove ZenRows as a BYOK provider. The ZenRows scrape executor was
-- never built — no `@zenrows/sdk` import ever landed, and the tool-step
-- primitive that would have consumed a 'zenrows' key was dropped with
-- the Experts pipeline (0059_drop_experts). Web scraping in the rebuilt
-- AI layer is handled by Tavily (fast search) + Firecrawl (deep scrape /
-- dataset builds), not a per-user ZenRows key.
--
-- This narrows the `user_api_keys.provider` CHECK back to the six
-- supported LLM providers. There are no users on the platform, but we
-- DELETE any stray 'zenrows' rows first so the ALTER cannot fail on
-- pre-existing data (the migration role bypasses RLS).
-- ────────────────────────────────────────────────────────────────

DELETE FROM user_api_keys WHERE provider = 'zenrows';

--> statement-breakpoint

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
    'perplexity'
  ));
