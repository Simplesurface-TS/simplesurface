-- Migration 0011: Clerk auth + orgs.
--
-- Sprint 7 replaces email/password auth with Clerk (Round-3 decision).
-- Clerk orgs are the top-level billing entity; workspaces become
-- children of orgs. Users get lazy-upserted on first authenticated
-- request from their Clerk JWT claims — no webhook for user creation,
-- only for orgs and `user.deleted`.
--
-- Migration shape:
--   1. CREATE TABLE orgs
--   2. ALTER users: add clerk_user_id (unique), add deleted_at, drop password_hash
--   3. ALTER workspaces: add org_id FK
--   4. Backfill: one synthetic "Dev Org" for every existing workspace
--      owner (the seed-dev row carries through cleanly).
--   5. Extend RLS helper to include current org id + the policies that
--      gate workspaces via (a) direct membership OR (b) org membership.
--
-- Idempotency: adds are guarded with `IF NOT EXISTS`. Drops are
-- one-shot — the Drizzle migration tracker (`drizzle.__drizzle_migrations`)
-- prevents re-application, so the drop is safe.

--> statement-breakpoint

-- 1. orgs table.
CREATE TABLE IF NOT EXISTS orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clerk_org_id text UNIQUE NOT NULL,
  name text NOT NULL,
  -- Plan is a free-text string rather than an enum because Clerk
  -- dashboard plan names evolve independently of our schema
  -- migrations. App-level code interprets it; the DB stays loose.
  plan text NOT NULL DEFAULT 'individual',
  is_personal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz NULL
);

--> statement-breakpoint

-- 2a. users: add clerk_user_id. NULLABLE initially so the backfill
-- below can populate it without a default; flipped to NOT NULL + UNIQUE
-- at the end of this step.
ALTER TABLE users ADD COLUMN IF NOT EXISTS clerk_user_id text;

--> statement-breakpoint

-- 2b. Backfill clerk_user_id. The Sprint-6 dev seed row gets a
-- stable synthetic id (`dev_seed_001`) so the rewritten seed-dev.ts
-- can locate it on re-run. Any other users (shouldn't exist in dev,
-- but hardens the migration) get `legacy_<shortid>` which lets the
-- UNIQUE constraint hold; such rows will fail Clerk login and must
-- be re-invited.
UPDATE users
SET clerk_user_id = 'dev_seed_001'
WHERE id = '00000000-0000-0000-0000-00000000d001'
  AND clerk_user_id IS NULL;

--> statement-breakpoint

UPDATE users
SET clerk_user_id = 'legacy_' || SUBSTRING(id::text, 1, 8)
WHERE clerk_user_id IS NULL;

--> statement-breakpoint

-- 2c. Now enforce NOT NULL + UNIQUE.
ALTER TABLE users ALTER COLUMN clerk_user_id SET NOT NULL;

--> statement-breakpoint

ALTER TABLE users ADD CONSTRAINT users_clerk_user_id_unique UNIQUE (clerk_user_id);

--> statement-breakpoint

-- 2d. users: add soft-delete column for user.deleted webhook.
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL;

--> statement-breakpoint

-- 2e. users: drop the password column (email/password auth is gone).
-- `IF EXISTS` guard so a freshly initialised DB that never had the
-- column survives the migration.
ALTER TABLE users DROP COLUMN IF EXISTS password_hash;

--> statement-breakpoint

-- 3a. workspaces: add org_id. Nullable during backfill, enforced
-- NOT NULL at the end.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS org_id uuid NULL REFERENCES orgs(id);

--> statement-breakpoint

-- 3b. Backfill org_id. Every existing workspace gets attached to a
-- personal "Dev Org" keyed off the owner's clerk_user_id. We create
-- the org row on the fly if it doesn't exist.
--
-- This loop-like CTE:
--   * upsert one orgs row per distinct workspace owner (is_personal=true,
--     plan='individual')
--   * then update workspaces.org_id to that row
INSERT INTO orgs (clerk_org_id, name, plan, is_personal)
SELECT
  'dev_personal_' || u.clerk_user_id,
  COALESCE(u.name, u.email) || '''s Personal Org',
  'individual',
  true
FROM users u
JOIN workspaces w ON w.owner_id = u.id
ON CONFLICT (clerk_org_id) DO NOTHING;

--> statement-breakpoint

UPDATE workspaces w
SET org_id = o.id
FROM users u, orgs o
WHERE w.owner_id = u.id
  AND o.clerk_org_id = 'dev_personal_' || u.clerk_user_id
  AND w.org_id IS NULL;

--> statement-breakpoint

-- 3c. Enforce NOT NULL on the new FK.
ALTER TABLE workspaces ALTER COLUMN org_id SET NOT NULL;

--> statement-breakpoint

-- 3d. Index the FK for the common access pattern (list workspaces
-- within an org).
CREATE INDEX IF NOT EXISTS idx_workspaces_org_id ON workspaces(org_id);

--> statement-breakpoint

-- 4. RLS extension: a second session-local variable threads the
-- caller's active org id. New/updated policies let a user access a
-- workspace either (a) via direct workspace membership (legacy path)
-- OR (b) via membership in the workspace's parent org. (b) is the
-- typical path once Clerk org membership replaces our in-DB
-- workspace_members rows for read-only accesses.
--
-- Helper function returning the current org id (nullable — callers
-- that haven't set it get a fail-closed empty set).
CREATE OR REPLACE FUNCTION app_current_org_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_org_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

--> statement-breakpoint

-- Replace the four existing workspace-scoped policies so they also
-- admit access when the row's workspace belongs to the caller's
-- active org. Drop + recreate rather than ALTER because PostgreSQL
-- has no ALTER POLICY for the USING/WITH CHECK expressions.
DROP POLICY IF EXISTS workspace_members_isolation ON workspace_members;

--> statement-breakpoint

CREATE POLICY workspace_members_isolation ON workspace_members
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  );

--> statement-breakpoint

DROP POLICY IF EXISTS canvas_states_isolation ON canvas_states;

--> statement-breakpoint

CREATE POLICY canvas_states_isolation ON canvas_states
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  );

--> statement-breakpoint

DROP POLICY IF EXISTS document_states_isolation ON document_states;

--> statement-breakpoint

CREATE POLICY document_states_isolation ON document_states
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  );

--> statement-breakpoint

DROP POLICY IF EXISTS files_isolation ON files;

--> statement-breakpoint

CREATE POLICY files_isolation ON files
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  );
