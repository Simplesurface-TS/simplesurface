-- Moe Studio v1.X — widen moe_steps.output_type CHECK to include 'image'.
--
-- The text-only output_type allowlist baked in 0033 was ('text',
-- 'markdown', 'table', 'json'). Adding image-generation Expert steps
-- (Fireworks FLUX / SSD-1B) requires a fifth value. The matching
-- TypeScript Zod schema in packages/shared/src/types/moe-studio.ts and
-- the MoeStepOutputType union are widened in the same PR.
--
-- The output_actions JSONB column already accepts any record shape
-- ({ kind: ... } with no DB-level CHECK), so no migration is needed
-- for the new "image_block" action — it's purely an application-layer
-- string the run executor reads.

ALTER TABLE moe_steps
  DROP CONSTRAINT IF EXISTS moe_steps_output_type_check;

ALTER TABLE moe_steps
  ADD CONSTRAINT moe_steps_output_type_check
  CHECK (output_type IN ('text', 'markdown', 'table', 'json', 'image'));
