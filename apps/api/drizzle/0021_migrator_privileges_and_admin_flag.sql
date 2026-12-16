-- Migration 0021: codify blitz_migrator privileges + add
-- users.is_admin BOOLEAN. Bundles two unrelated additions
-- because both are tiny + both touch privilege-adjacent surfaces.
--
-- Sprint 13 (B3 + C5).
--
-- Part A — versioned blitz_migrator privileges + DEFAULT PRIVILEGES
-- -----------------------------------------------------------------
-- Pre-13 the blitz_migrator role had its CREATE privileges granted
-- out-of-band by CTPO during the 12.5h deploy chain (see
-- docs/runbooks/cloud-sql-roles.md). Future migrations adding new
-- tables had to remember to GRANT SELECT/INSERT/UPDATE/DELETE to
-- blitz_app + blitz_api_app explicitly — easy to forget,
-- surfaced as silent "permission denied" 500s in the API logs.
--
-- This migration:
--   1. GRANTs blitz_migrator the CREATE + USAGE on schema public
--      it needs to run drizzle migrations. Idempotent via
--      `GRANT ... TO ...` semantics (postgres GRANTs are
--      idempotent at the role-membership level).
--   2. Sets ALTER DEFAULT PRIVILEGES so every NEW object the
--      migrator creates inherits the runtime-role grants. Future
--      migrations don't need explicit GRANT blocks.
--
-- Why this works on staging (where CTPO already applied the
-- ALTERs out-of-band): postgres ALTER DEFAULT PRIVILEGES is
-- idempotent — re-applying the same FOR ROLE / IN SCHEMA / GRANT
-- combination doesn't create duplicate ACLs. Re-running this
-- migration on a caught-up staging instance is a no-op. Re-running
-- on a fresh prod instance applies the privileges from scratch.
--
-- The CREATE / USAGE GRANTs to blitz_migrator are wrapped in DO
-- blocks that check `pg_has_role` so the migration tolerates
-- environments where the role doesn't yet exist (e.g. a local
-- dev DB that skipped migration 0012). Otherwise the GRANT would
-- error and the migration would fail.

-- Part A.1: GRANT CREATE + USAGE on schema public to blitz_migrator
-- (only if the role exists). schema-level CREATE lets the migrator
-- add new tables; USAGE is required to interact with anything in
-- the schema at all.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_migrator') THEN
    EXECUTE 'GRANT CREATE, USAGE ON SCHEMA public TO blitz_migrator';
  END IF;
END
$$;
--> statement-breakpoint

-- Part A.2: ALTER DEFAULT PRIVILEGES so every table/sequence the
-- migrator creates from now on inherits the runtime-role grants
-- automatically. Future migrations don't need GRANT blocks.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_migrator')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_app')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_api_app')
  THEN
    EXECUTE
      'ALTER DEFAULT PRIVILEGES FOR ROLE blitz_migrator IN SCHEMA public ' ||
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO blitz_app, blitz_api_app';
    EXECUTE
      'ALTER DEFAULT PRIVILEGES FOR ROLE blitz_migrator IN SCHEMA public ' ||
      'GRANT USAGE, SELECT ON SEQUENCES TO blitz_app, blitz_api_app';
  END IF;
END
$$;
--> statement-breakpoint

-- Part B — users.is_admin BOOLEAN (Sprint 13 C5 + E2 dependency)
-- -----------------------------------------------------------------
-- C5 needs an admin role flag for the new `POST /admin/templates/
-- global` endpoint (sets canvas_templates.org_id = NULL). E2's
-- hard-delete-sweep cron also needs it (the seeded system admin
-- user calls /admin/hard-delete-sweep daily).
--
-- Schema: BOOLEAN NOT NULL DEFAULT false. Nullable would
-- complicate every authz check ("is null === false?"). Default
-- false means existing users + new signups are non-admin; the
-- few admins are flipped manually via SQL or the future admin
-- dashboard.

ALTER TABLE users
  ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT false;
--> statement-breakpoint

-- Part C — system admin user for cron (Sprint 13 E3 dependency)
-- -----------------------------------------------------------------
-- The hard-delete-sweep cron (E3) authenticates via OIDC token
-- carrying a Cloud Run service account claim. The auth middleware
-- maps that claim to a users row; for the cron, we need a
-- dedicated "system" admin user with a stable, well-known UUID
-- so the OIDC subject mapping is deterministic.
--
-- Why a real users row instead of bypassing auth: keeping the
-- cron on the same authz surface as everything else means the
-- audit trail (who-deleted-what) stays uniform, and the admin
-- flag check is the SAME predicate the API uses for human admin
-- routes.
--
-- The UUID here is a fixed sentinel (the namespace UUID for
-- "blitz-v3-system-admin"). docs/runbooks/system-users.md
-- documents the mapping; docs/runbooks/cloud-sql-roles.md
-- references this row.
--
-- Idempotent via ON CONFLICT DO NOTHING — re-running the
-- migration on staging (where the row already exists from a
-- prior application) is a no-op.

INSERT INTO users (id, email, name, clerk_user_id, role, is_admin)
VALUES (
  '00000000-0000-0000-0000-0000000bbbbb',
  'system-admin@blitz-v3.internal',
  'Blitz System Admin',
  -- clerk_user_id has a UNIQUE constraint; we use a non-Clerk-
  -- shaped sentinel so an accidental Clerk webhook can't conflict
  -- with this row. Auth middleware treats the system admin as a
  -- bypass-Clerk path keyed by OIDC subject (see middleware doc).
  'system:blitz-v3-cron',
  'admin',
  true
)
ON CONFLICT (clerk_user_id) DO NOTHING;
--> statement-breakpoint

-- Part D — explicit GRANTs on existing tables (catch-up, Sprint 13 B3)
-- ---------------------------------------------------------------------
-- The DEFAULT PRIVILEGES from Part A.2 only apply to NEW objects.
-- Existing tables (most of them, since the schema is already mature)
-- need their GRANTs explicitly. This block re-applies the GRANTs to
-- every public-schema table the runtime roles need to read/write.
-- Idempotent: postgres GRANT is replace-not-append at the (role,
-- privilege, object) tuple level.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_app')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_api_app')
  THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blitz_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blitz_api_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO blitz_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO blitz_api_app';
  END IF;
END
$$;
