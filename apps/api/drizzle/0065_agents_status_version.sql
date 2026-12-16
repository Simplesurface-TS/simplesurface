-- Migration 0065: agents.status + agents.version — design-time publish state
-- + a monotonic config-version counter (Moe Studio, Phase 7 / Inc 7.2a).
--
-- ADDITIVE + behavior-preserving. This is the wedge increment: it adds the
-- two columns the later Studio slices branch on and changes NOTHING about how
-- agents run today.
--   * status  — 'draft' | 'published'. Backfilled to 'published' for every
--     existing row, so the chat orchestrator (which resolves the live agent
--     row by id and runs it unchanged) keeps running every current agent
--     exactly as before. The design-time publish-gate (7.2b) is what will set
--     status='draft' on a config it blocks at save time; the orchestrator's
--     "only run published agents" branch also lands in 7.2b — NOT here.
--   * version — monotonic int >= 1, bumped on each successful (gated) publish.
--     The snapshot-on-publish history table lands in 7.2f. Defaults to 1 for
--     every existing row.
--
-- The Drizzle mirror in packages/knowledge/src/schema.ts declares both as
-- plain columns; this SQL migration OWNS the CHECK constraint (same division
-- of labour as 0057, where the migration owns the RLS policy and the mirror
-- is column-only).
--
-- Idempotency (replay discipline): ADD COLUMN IF NOT EXISTS; the CHECK is
-- added guarded via a pg_constraint lookup.

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'published';

--> statement-breakpoint

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_status_check'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_status_check CHECK (status IN ('draft', 'published'));
  END IF;
END
$$;
