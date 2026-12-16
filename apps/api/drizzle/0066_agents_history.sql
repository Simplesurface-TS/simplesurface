-- Migration 0066: agents_history — per-agent config version snapshots (Moe
-- Studio, Phase 7 / Inc 7.2f: versioning + rollback).
--
-- Each row is a snapshot of an agent's config AS IT WAS at a given `version`,
-- taken just BEFORE that version was superseded by an edit. So an agent at
-- live version N has history rows for versions 1..N-1; restoring version v
-- re-publishes that snapshot's config as a NEW version (never destructive —
-- the then-current state is snapshotted first, and the restore re-runs the
-- publish-gate against current confidential rules).
--
-- Owner-scoped RLS, identical posture to `agents` (migration 0057):
--   ENABLE + FORCE row-level security; single owner policy on
--   owner_user_id = app_current_user_id() (USING + WITH CHECK). owner_user_id
--   is denormalised from the parent agent so the snapshot is gated without a
--   join. agent_id is FK-less (same knowledge-package boundary as agents).
--
-- No org_id: v1 agents are single-owner (org-shared agents are a later tier).
-- The snapshot columns mirror the `agents` config columns 1:1 (incl. the
-- 7.2a status/version) so a restore is a straight field copy.
--
-- Idempotency: CREATE TABLE / INDEX IF NOT EXISTS; CREATE POLICY guarded.

CREATE TABLE IF NOT EXISTS agents_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The agent this snapshot belongs to. FK-less (knowledge-package boundary);
  -- RLS + the explicit owner filter are the gate.
  agent_id        uuid NOT NULL,
  -- Denormalised owner for the RLS gate (matches the parent agent's owner).
  owner_user_id   uuid NOT NULL,
  -- The version number this snapshot represents (the agent's `version` at the
  -- time the snapshot was taken).
  version         integer NOT NULL,
  -- Snapshotted config — mirrors agents' config columns.
  name            varchar(60) NOT NULL,
  description     varchar(140) NOT NULL DEFAULT '',
  instructions    text NOT NULL DEFAULT '',
  model           varchar(64) NOT NULL,
  allowed_skills  text[] NOT NULL DEFAULT '{}'::text[],
  allowed_tools   text[] NOT NULL DEFAULT '{}'::text[],
  status          varchar(16) NOT NULL,
  -- When the snapshot was taken (i.e. when this version was superseded).
  created_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS agents_history_agent_idx
  ON agents_history (agent_id, version DESC);

--> statement-breakpoint

-- One snapshot per (agent, version) — a version number is taken at most once.
CREATE UNIQUE INDEX IF NOT EXISTS agents_history_agent_version_uniq
  ON agents_history (agent_id, version);

--> statement-breakpoint

ALTER TABLE agents_history ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE agents_history FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'agents_history'
      AND policyname = 'agents_history_owner_access'
  ) THEN
    CREATE POLICY agents_history_owner_access
      ON agents_history
      USING (owner_user_id = app_current_user_id())
      WITH CHECK (owner_user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON agents_history TO blitz_api_app;
