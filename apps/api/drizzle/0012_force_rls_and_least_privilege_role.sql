-- Migration 0012: FORCE row-level security + least-privilege runtime role.
--
-- Pre-Sprint-7.1 state:
--   - The DB role the API connects with (`blitz` in dev, the IAM-mapped
--     service account in Cloud SQL) is a superuser with `BYPASSRLS`.
--   - Tables that did `ENABLE ROW LEVEL SECURITY` in 0005/0010 therefore
--     had policies that NEVER evaluated. Tenant isolation was entirely
--     application-level (`requireWorkspaceAccess`, `requireOrgMembership`).
--
-- This migration closes that gap:
--
--   1. Creates a least-privilege runtime role `blitz_api_app` (LOGIN,
--      no BYPASSRLS, no SUPERUSER / CREATEROLE / CREATEDB). Grants
--      DML + sequence USAGE + EXECUTE on the `app_current_*` helpers;
--      owns NO tables, so it can't ALTER their RLS state.
--
--   2. Creates a migrator role `blitz_migrator` (LOGIN, BYPASSRLS) for
--      schema migrations + seed-dev. Dev's existing `blitz` role stays
--      usable as an elevated role; `blitz_migrator` is the canonical
--      name the .env + docs reference going forward.
--
--   3. Applies `FORCE ROW LEVEL SECURITY` to every tenant-scoped table
--      that already has RLS enabled. FORCE makes policies evaluate
--      even for the table owner, so role drift (accidental BYPASSRLS
--      grant) can't punch through tenant isolation.
--
-- Out of scope for this migration (per Sprint 7.1 non-goals):
--   - Adding RLS to tables that don't have it today (workspaces,
--     users, orgs, canvas_templates). `workspaces` in particular is a
--     known gap documented in the runbook; enabling it requires
--     refactoring direct `fastify.db.insert/update` calls in the
--     workspaces routes to go through `withRLS`. Scheduled as a
--     Sprint 7.2 follow-up.
--   - Policy rewrites beyond bug fixes surfaced by enforcement.
--
-- Idempotency: role creation is guarded with DO-blocks so re-running
-- the migration on an env where the roles already exist is a no-op.
-- FORCE ROW LEVEL SECURITY is idempotent at the statement level.

--> statement-breakpoint

-- 1. Runtime role (least-privilege).
--
-- The actual LOGIN password is set OUT-OF-BAND (via the Cloud SQL
-- admin API in staging/prod, or a local `ALTER ROLE blitz_api_app
-- WITH PASSWORD '…'` in dev). The migration creates the role with
-- NOLOGIN so a forgotten password-set step fails loudly rather than
-- silently leaving an open-password account.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_api_app') THEN
    CREATE ROLE blitz_api_app
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOBYPASSRLS
      INHERIT;
  END IF;
END
$$;

--> statement-breakpoint

-- Enforce the least-privilege bits even if the role pre-existed with
-- different attributes (defensive: a previously-created role gets
-- tightened on every migration run).
--
-- Deployment Sprint fix: Cloud SQL's `postgres` user is
-- `cloudsqlsuperuser`, not `rolsuper` — it can CREATE a role with
-- NOSUPERUSER / NOBYPASSRLS attributes (via the DO block above) but
-- CANNOT `ALTER ROLE` those attributes on existing roles (error
-- "Only roles with the SUPERUSER attribute may change the SUPERUSER
-- attribute"). We guard the defensive ALTER behind a rolsuper check
-- so the migration still applies in Cloud SQL. In local dev (true
-- superuser) the ALTER runs and tightens any drift.
DO $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    ALTER ROLE blitz_api_app
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOBYPASSRLS;
  ELSE
    RAISE NOTICE 'Skipping defensive ALTER ROLE blitz_api_app — current_user (%) lacks rolsuper (e.g. Cloud SQL postgres). CREATE ROLE above already set the intended attributes.', current_user;
  END IF;
END
$$;

--> statement-breakpoint

-- 2. Migrator role (elevated; used for `pnpm db:migrate` + seed-dev).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_migrator') THEN
    CREATE ROLE blitz_migrator
      NOLOGIN
      NOSUPERUSER
      CREATEDB
      NOCREATEROLE
      BYPASSRLS
      INHERIT;
  END IF;
END
$$;

--> statement-breakpoint

-- Deployment Sprint fix (same as above): guard the defensive ALTER
-- so Cloud SQL's cloudsqlsuperuser `postgres` doesn't error. CREATE
-- ROLE above sets BYPASSRLS at creation time; ALTER is only needed
-- to override a pre-existing role's attributes, which requires true
-- rolsuper.
DO $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    ALTER ROLE blitz_migrator BYPASSRLS;
  ELSE
    RAISE NOTICE 'Skipping defensive ALTER ROLE blitz_migrator — current_user (%) lacks rolsuper.', current_user;
  END IF;
END
$$;

--> statement-breakpoint

-- 3. Grants for blitz_api_app.
--
-- Schema USAGE so the role can resolve table names.
GRANT USAGE ON SCHEMA public TO blitz_api_app;

--> statement-breakpoint

-- DML on every existing table. Future tables inherit via the default
-- privileges block below.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blitz_api_app;

--> statement-breakpoint

-- Sequences — uuids are generated server-side but some tables may
-- fall back to identity columns; granting USAGE keeps future default
-- id columns working.
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO blitz_api_app;

--> statement-breakpoint

-- EXECUTE on the helper functions the RLS policies read.
GRANT EXECUTE ON FUNCTION app_current_user_id() TO blitz_api_app;

--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_current_org_id() TO blitz_api_app;

--> statement-breakpoint

-- `gen_random_uuid()` lives in the pgcrypto (or built-in in newer
-- Postgres) extension; grant EXECUTE so insert defaults work.
-- NB: `gen_random_uuid()` is a built-in in PG 13+, no GRANT needed;
-- the line is kept explicit so it fails loudly on older Postgres where
-- the function lives in an extension with tighter grants.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'gen_random_uuid') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION gen_random_uuid() TO blitz_api_app';
  END IF;
END
$$;

--> statement-breakpoint

-- Default privileges for FUTURE tables/sequences in this schema.
-- Without this, a new migration that creates a table would leave
-- blitz_api_app unable to read it until grants are re-run.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO blitz_api_app;

--> statement-breakpoint

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO blitz_api_app;

--> statement-breakpoint

-- 4. FORCE RLS on every tenant-scoped table that already has it
-- enabled. This makes policies evaluate even for table owners —
-- defense-in-depth against a future role being granted BYPASSRLS.
--
-- Tables NOT forced here:
--   * users, orgs — no RLS today; the Clerk lazy-upsert + webhook
--     handlers write without a session-variable context. Sprint 7.1
--     leaves them RLS-free. Privacy at read time is enforced by
--     app-level checks (`requireAdmin`, `requireOrgMembership`).
--   * workspaces — RLS never enabled; see the Sprint-7.2 follow-up
--     note at the top of this migration. FORCE-ing an RLS-disabled
--     table is a no-op but misleading; we skip it rather than imply
--     protection that doesn't exist.
--   * canvas_templates — shared library content, intentionally
--     global.
--   * __drizzle_migrations — migrator-only; never accessed at runtime.

ALTER TABLE workspace_members FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE canvas_states FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE document_states FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE documents FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE files FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_sources FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_citations FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- 5. Policy bug fix: the existing `workspace_members_isolation`
-- policy self-references `workspace_members` inside its USING /
-- WITH CHECK subquery. With RLS enforced for the first time
-- (FORCE above), every read on workspace_members now has to
-- evaluate the policy, whose subquery also reads workspace_members,
-- whose subquery also reads workspace_members… Postgres catches
-- this and raises `infinite recursion detected in policy for
-- relation "workspace_members"` on every query.
--
-- The fix is to replace the self-referential first branch with a
-- direct `user_id = app_current_user_id()` check — a user can
-- always see their own membership rows regardless of org context.
-- The org-scoped second branch (workspace_id IN workspaces-in-org)
-- stays unchanged and still covers team-member visibility.
--
-- Scope narrowing: the old policy permitted a member of workspace
-- W to see EVERY other membership on W. The new policy only
-- permits visibility into memberships (a) the user owns
-- personally, or (b) any in a workspace whose parent org the
-- user is currently acting under. For the current UI surfaces
-- this is actually more correct (org-scoped team views) and the
-- narrower case (workspace-scoped team views for non-org members)
-- isn't yet used anywhere. Sprint 7.2 can widen again if needed.
DROP POLICY IF EXISTS workspace_members_isolation ON workspace_members;

--> statement-breakpoint

CREATE POLICY workspace_members_isolation ON workspace_members
  USING (
    user_id = app_current_user_id()
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  )
  WITH CHECK (
    user_id = app_current_user_id()
    OR workspace_id IN (
      SELECT w.id FROM workspaces w
      WHERE w.org_id = app_current_org_id()
    )
  );
