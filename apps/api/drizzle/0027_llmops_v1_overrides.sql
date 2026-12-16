-- Migration 0027: LLMOps v1 — workspace model overrides + persona forks.
--
-- Sprint 16.8 §3.1 + §3.2 deliverables. Two new tables that turn
-- Blitz from a single-shared-config tool into a per-workspace
-- customizable platform:
--
--   1. workspace_model_overrides — per-workspace, per-skill model
--      pinning. Analyst can route their EV-charging market-sizing
--      runs through Opus while everyone else's stays on Sonnet.
--
--   2. workspace_persona_forks — per-workspace persona body
--      override. Analyst can fork moe-analyst.md for their workspace
--      ("we write British English" / "no external URLs in our
--      regulated industry") without touching the GLOBAL persona.
--
-- BYOK (per-workspace Anthropic API key) is OUT of scope per
-- SPRINT_16_8_PLAN §3.3 — needs KMS-grade encryption + secret
-- rotation + encryption-context binding; that's a dedicated sprint.
--
-- RLS posture (Sprint 16.6 §6 lock #1, carried forward):
--   - Both tables FORCE RLS. Policy: workspace_id IN
--     (workspace_members where user_id = app_current_user_id()).
--   - The double-layer pattern (`withRLS` tx + `requireWorkspaceAccess`)
--     applies at the route layer; this migration is the FORCED-RLS
--     defense-in-depth backstop.
--
-- Idempotency (Sprint 14 B1 replay discipline):
--   - CREATE TABLE IF NOT EXISTS, ADD CONSTRAINT IF NOT EXISTS
--     (where supported), CREATE POLICY guarded by pg_policies lookup.
--   - Re-running on a caught-up DB is a no-op.
--
-- Privileges inherited via ALTER DEFAULT PRIVILEGES from migration
-- 0021. Explicit grants kept for the fresh-DB-replay edge case
-- (default grants not yet effective on a brand-new role).

-- ────────────────────────────────────────────────────────────────
-- workspace_model_overrides — per-workspace, per-skill model pin
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_model_overrides (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- NULL skill_name = "default for any skill in this workspace
  -- without its own override". Concrete skill_name = override for
  -- that specific skill (per-skill takes precedence over default
  -- in the runtime resolution chain — see _runtime.ts).
  skill_name      text,
  model_id        text NOT NULL,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- One override row per (workspace, skill_name) pair. NULL skill_name
-- is treated as the workspace-default; coerced to empty string in
-- the UNIQUE index so two NULL rows don't both sneak in
-- (Postgres treats NULL as distinct in UNIQUE indexes by default).
CREATE UNIQUE INDEX IF NOT EXISTS workspace_model_overrides_unique
  ON workspace_model_overrides (workspace_id, COALESCE(skill_name, ''));

--> statement-breakpoint

-- Lookup index for the runtime resolution path: at skill run start,
-- runSkill queries this table for the resolved model id. Workspace-
-- scoped lookup is the hot path; skill_name is the secondary key.
CREATE INDEX IF NOT EXISTS workspace_model_overrides_lookup
  ON workspace_model_overrides (workspace_id, skill_name);

--> statement-breakpoint

-- model_id range gate (Sprint 16.8 §5 lock #1: static enum for v1).
-- Sprint 16.10+ adds a custom-model registry; until then a buggy
-- client posting an arbitrary string fails at the DB layer.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_model_overrides_model_id_allowlist'
  ) THEN
    ALTER TABLE workspace_model_overrides
      ADD CONSTRAINT workspace_model_overrides_model_id_allowlist
        CHECK (model_id IN (
          'claude-haiku-4-5',
          'claude-sonnet-4-6',
          'claude-opus-4-1'
        ));
  END IF;
END
$$;

--> statement-breakpoint

ALTER TABLE workspace_model_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_model_overrides FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'workspace_model_overrides'
      AND policyname = 'workspace_model_overrides_member_access'
  ) THEN
    CREATE POLICY workspace_model_overrides_member_access
      ON workspace_model_overrides
      USING (
        workspace_id IN (
          SELECT workspace_id FROM workspace_members
          WHERE user_id = app_current_user_id()
        )
      )
      WITH CHECK (
        workspace_id IN (
          SELECT workspace_id FROM workspace_members
          WHERE user_id = app_current_user_id()
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_model_overrides TO blitz_api_app;

-- ────────────────────────────────────────────────────────────────
-- workspace_persona_forks — per-workspace persona body override
-- ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_persona_forks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- 'moe-analyst' is the only persona name v1 expects. Future
  -- personas reuse the table by adding new (workspace_id,
  -- persona_name) rows; no schema changes needed.
  persona_name    text NOT NULL,
  -- The fork body. Replaces the GLOBAL persona body verbatim when
  -- present (Sprint 16.8 §5 lock #2). Capped at 50KB to keep system
  -- prompts bounded; the moe-analyst.md global is ~3KB so 50KB is
  -- ~16x headroom.
  prompt_body     text NOT NULL,
  -- The base persona version this fork was created against. The
  -- LLMOps panel surfaces an "out of date" warning if the global
  -- base bumps. Format is opaque (e.g. "1.0.0", "v2-2026-04-30");
  -- the registry's version field is the comparator.
  base_version    text NOT NULL,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

-- One fork per (workspace, persona). v1 expects 0 or 1 row per
-- workspace (only moe-analyst is forkable today).
CREATE UNIQUE INDEX IF NOT EXISTS workspace_persona_forks_unique
  ON workspace_persona_forks (workspace_id, persona_name);

--> statement-breakpoint

-- Lookup index for the persona-loader resolution path.
CREATE INDEX IF NOT EXISTS workspace_persona_forks_lookup
  ON workspace_persona_forks (workspace_id, persona_name);

--> statement-breakpoint

-- prompt_body length gate. 50KB upper bound matches the Anthropic
-- system-prompt practical limit (well under the 200K context window
-- once cached preamble + tools + user message are factored in).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_persona_forks_body_len'
  ) THEN
    ALTER TABLE workspace_persona_forks
      ADD CONSTRAINT workspace_persona_forks_body_len
        CHECK (length(prompt_body) BETWEEN 1 AND 51200);
  END IF;
END
$$;

--> statement-breakpoint

ALTER TABLE workspace_persona_forks ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_persona_forks FORCE  ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'workspace_persona_forks'
      AND policyname = 'workspace_persona_forks_member_access'
  ) THEN
    CREATE POLICY workspace_persona_forks_member_access
      ON workspace_persona_forks
      USING (
        workspace_id IN (
          SELECT workspace_id FROM workspace_members
          WHERE user_id = app_current_user_id()
        )
      )
      WITH CHECK (
        workspace_id IN (
          SELECT workspace_id FROM workspace_members
          WHERE user_id = app_current_user_id()
        )
      );
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_persona_forks TO blitz_api_app;
