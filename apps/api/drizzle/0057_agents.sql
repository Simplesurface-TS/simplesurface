-- Migration 0057: agents — user-authored conversational personas (Moe Studio).
--
-- An Agent is a user-authored persona that inhabits the Moe chat in place of
-- the default Moe. It carries its own instructions (system prompt body), a
-- chosen subset of skills it may invoke implicitly (run_skill gate), and a
-- chosen set of tools it may call (first-party tool ids + `connector:<uuid>`
-- references to the owner's connectors). The chat orchestrator loads the row
-- for a conversation's agent_id and builds an ad-hoc persona from it
-- (instructions -> systemPromptFragment, allowed_tools -> registry tool gate,
-- allowed_skills -> run_skill gate). A NULL agent_id on a conversation = the
-- file-based default Moe persona (apps/api/src/personas/moe-analyst.md); Moe
-- is intentionally NOT a row here.
--
-- Replaces the multi-step "Expert" pipeline (moe_experts + moe_steps + …) as
-- the unit of customization. Those tables are retired in a later migration
-- once Agents fully supersede them.
--
-- RLS posture (matches connectors — migration 0056, and moe_experts — 0033):
--   - ENABLE + FORCE row-level security.
--   - Single owner policy `agents_owner_access` gating both USING (read) and
--     WITH CHECK (write) on owner_user_id = app_current_user_id(). So an agent
--     is visible + mutable only to its owner; the orchestrator loads it inside
--     the chat's withRLS tx, so a conversation can only ever run the
--     conversation-owner's own agents.
--
-- v1 is single-owner; org_id is reserved for v2 org-shared agents (NULL for
-- every v1 row). Soft-delete via deleted_at; CRUD reads filter
-- `WHERE deleted_at IS NULL` and the orchestrator treats a soft-deleted or
-- disabled agent as not-found (falls back to default Moe / refuses per route).
--
-- Idempotency (replay discipline): CREATE TABLE / INDEX guarded with
-- IF NOT EXISTS; CREATE POLICY guarded via a pg_policies lookup.

-- ────────────────────────────────────────────────────────────────
-- 1. agents — per-user conversational personas.
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS agents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Clerk-managed FK; no DB-side FK to `users`. RLS is the gate.
  owner_user_id   uuid NOT NULL,
  -- Reserved for v2 org-shared agents; NULL = personal (v1 default).
  org_id          uuid,
  name            varchar(60) NOT NULL,
  -- One-line summary shown under the name in the chat switcher + Studio card.
  description     varchar(140) NOT NULL DEFAULT '',
  -- The agent's system prompt body ("Instructions" in the Studio editor).
  instructions    text NOT NULL DEFAULT '',
  -- Canonical model id (model-registry.ts) the agent's chat turns run on.
  model           varchar(64) NOT NULL DEFAULT 'claude-sonnet-4-6',
  -- Skill ids the agent may invoke implicitly (subset of the skill registry).
  allowed_skills  text[] NOT NULL DEFAULT '{}'::text[],
  -- Tool ids the agent may call: first-party ids + `connector:<uuid>`.
  allowed_tools   text[] NOT NULL DEFAULT '{}'::text[],
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- NULL = live; timestamp = soft-deleted. CRUD reads MUST filter.
  deleted_at      timestamptz
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS agents_owner_idx
  ON agents (owner_user_id, deleted_at);

--> statement-breakpoint

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE agents FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'agents'
      AND policyname = 'agents_owner_access'
  ) THEN
    CREATE POLICY agents_owner_access
      ON agents
      USING (owner_user_id = app_current_user_id())
      WITH CHECK (owner_user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON agents TO blitz_api_app;
