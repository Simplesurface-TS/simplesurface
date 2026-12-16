-- Neutralize the seeded Moe greeting (drop the mascot persona; neutral
-- professional voice for the analyst audience). Only updates the
-- singleton row if it STILL holds the original persona seed, so an
-- admin-customized greeting is preserved. Mirrors DEFAULT_MOE_MESSAGE
-- in apps/api/src/lib/ensure-moe-control-plane.ts.
UPDATE "moe_admin_config"
SET "default_message" = 'Research assistant for market and competitive analysis.'
WHERE "id" = 'singleton'
  AND "default_message" = 'Hi! I''m Moe — your AI analyst. Ask me to research a market, size an opportunity, run a SWOT, or scan competitors, and I''ll work it up on the canvas with sources.';
