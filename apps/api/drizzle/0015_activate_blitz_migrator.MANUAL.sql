-- Migration 0015: activate blitz_migrator as the service-bypass role
-- per the Sprint 7.2 design intent, so `fastify.adminDb` queries against
-- FORCE-RLS tenant tables (files, documents, ...) actually return rows.
--
-- ── Why this migration exists ─────────────────────────────────────
--
-- Sprint 7.2 migration 0012 created two distinct roles for a reason:
--
--   * `blitz_api_app` — runtime user, NOBYPASSRLS, RLS-enforced via
--     `withRLS(...)` session variables.
--   * `blitz_migrator` — migrator + service-bypass user, BYPASSRLS so
--     routes that cannot plumb a user context (HMAC-gated service
--     endpoints like /onlyoffice-download + /onlyoffice-save, and the
--     migration runner itself) can SELECT/UPDATE without a session.
--
-- `blitz_migrator` was created with BYPASSRLS but *NOLOGIN* and no
-- password. The intent was that environment provisioning would `ALTER
-- ROLE ... LOGIN PASSWORD ...` out-of-band and wire the role into the
-- `MIGRATIONS_DATABASE_URL` secret — the standard Postgres-on-cloud
-- idiom (passwords live in a secret manager, not in SQL migrations).
--
-- That wiring step didn't happen in the v3 staging provisioning, so:
--   * `MIGRATIONS_DATABASE_URL` secret ended up pointing at the Cloud
--     SQL `postgres` user instead of `blitz_migrator`.
--   * Cloud SQL's `postgres` is `cloudsqlsuperuser` — NOT a true PG
--     superuser — with attributes `CREATEROLE, CREATEDB, LOGIN`,
--     explicitly *not* `BYPASSRLS` or `SUPERUSER`. (Google reserves
--     real superuser; customers cannot create SUPERUSER roles.)
--   * Migration 0012's `ALTER TABLE files FORCE ROW LEVEL SECURITY;`
--     (with identical FORCE on every tenant table) meant `postgres`
--     silently returned zero rows to `fastify.adminDb` queries that
--     had no session variables set — because FORCE forces the table
--     owner to obey policies too, and the owner happens to be
--     `postgres`.
--
-- Symptom: `/onlyoffice-download` returned `{"error":"file_not_found"}`
-- on every single OnlyOffice edit session. Discovered during Sprint 11
-- round-trip verification; see docs/SPRINT_11.md for the full chain.
--
-- ── Documented prior art (this is not a Blitz-unique issue) ───────
--
-- This interaction is a well-known Postgres + Cloud SQL footgun:
--   * PostgreSQL 18 §5.9 (Row Security Policies) explicitly documents
--     that FORCE ROW LEVEL SECURITY makes table owners obey their own
--     policies — that's the point of FORCE.
--   * Cloud SQL for Postgres docs list the `postgres` user's
--     attributes as only CREATEROLE/CREATEDB/LOGIN.
--   * Bytebase's "Postgres RLS Footguns" blog lists both halves
--     (#4 on "superusers/owners bypass RLS" and #8 on "FORCE alone
--     isn't enough") as standard traps.
--
-- The canonical fix is the dedicated BYPASSRLS role — the Sprint 7.2
-- design. This migration activates it.
--
-- ── What this migration does ──────────────────────────────────────
--
-- 1. `ALTER ROLE blitz_migrator WITH LOGIN PASSWORD :'migrator_password'`
--    — enables the role for network login. The password itself is
--    supplied via psql -v and sourced from Secret Manager:
--    `blitz-migrator-password`. Passwords never live in migrations.
--
-- 2. `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA
--    public TO blitz_migrator` — DML on existing tenant tables.
--    BYPASSRLS alone doesn't imply table privileges; you need both.
--
-- 3. `GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO blitz_migrator`
--    — sequence USAGE so inserts resolve default ids for any legacy
--    identity columns we might migrate to later.
--
-- 4. `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--    GRANT ...` — default privileges scoped to objects *created by
--    postgres* (which is who runs migrations today). Any future
--    migration adding a tenant table will auto-grant DML to
--    blitz_migrator so adminDb reads don't break on the day the new
--    table ships.
--
-- 5. `GRANT EXECUTE ON FUNCTION app_current_{user,org}_id() TO
--    blitz_migrator` — parity with blitz_api_app grants. Strictly
--    unnecessary under BYPASSRLS (policy evaluation is short-
--    circuited) but preserves "least surprise" if a future query
--    runs with SET LOCAL ROLE from a non-BYPASSRLS session.
--
-- ── Out-of-band steps accompanying this migration ─────────────────
--
-- These must land in the same change-window as the migration:
--
--   a) Set the `blitz-migrator-password` secret in Secret Manager.
--      (Generated via `openssl rand -hex 32`.)
--   b) Rotate the `migrations-database-url` secret to the new URL
--      form: postgresql://blitz_migrator:<pwd>@localhost/<db>?host=...
--   c) Grant the runtime SA (`blitz-v3-app@...`) Secret Accessor on
--      both secrets.
--   d) Redeploy `blitz-v3-api-staging` so its connection pools close
--      and reopen against `blitz_migrator`.
--
-- See `docs/runbooks/cloud-sql-roles.md` for the runbook that walks
-- through (a)-(d). See `docs/SPRINT_11.md` for the Sprint 11 context
-- and Sprint 11.X follow-up (split migrator vs runtime-admin roles).

--> statement-breakpoint

-- 1. Enable LOGIN + set password. psql -v "migrator_password=<pwd>" is
-- the expected invocation; the value is sourced from the
-- `blitz-migrator-password` Secret Manager secret at apply time.
ALTER ROLE blitz_migrator WITH LOGIN PASSWORD :'migrator_password';

--> statement-breakpoint

-- 2. DML on existing tenant tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blitz_migrator;

--> statement-breakpoint

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO blitz_migrator;

--> statement-breakpoint

-- 3. Default privileges for tables created by `postgres` (the user
-- that runs migrations today). If a future sprint splits migrator +
-- runtime-admin roles (Sprint 11.X), re-run with a different FOR ROLE.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO blitz_migrator;

--> statement-breakpoint

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO blitz_migrator;

--> statement-breakpoint

-- 4. RLS helper function EXECUTE — parity with blitz_api_app. Strictly
-- unnecessary under BYPASSRLS, guarded for migration idempotency in
-- case the helpers don't exist yet (seed-from-empty scenario).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'app_current_user_id') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_current_user_id() TO blitz_migrator';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'app_current_org_id') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_current_org_id() TO blitz_migrator';
  END IF;
END
$$;
