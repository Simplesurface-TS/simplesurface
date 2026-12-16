# Local dev setup

This covers getting a Blitz v3 local dev env running from a fresh
clone. Sprint 7.1 added a required Postgres-role split; you must run
the "Local Postgres roles" section once per fresh DB or migrations
and tests will not behave correctly.

## Prerequisites

- Node ≥ 22.20 (pnpm's `engines` enforces this).
- pnpm ≥ 10.34.4.
- Postgres 16 running locally at `localhost:5432`.
- Redis: `docker compose up -d` starts it on `localhost:6379`. Set
  `REDIS_URL` in `.env`. If unset, the HTTP rate limiter falls back
  to an in-memory store (single process only). SSE run-resume,
  cost-cap counters, and simple.data caching expect Redis.

## First-run bootstrap

```bash
git clone <repo>
cd blitz-v3
pnpm install
cp .env.example apps/api/.env
```

Edit `apps/api/.env`:

- Pick local passwords for `blitz_api_app` and `blitz_migrator`.
- Set the two connection URLs to match the role names above.
- Fill in `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`,
  `CLERK_WEBHOOK_SECRET`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` from
  your Clerk dev instance.

## Local Postgres roles (Sprint 7.1)

The API connects with a least-privilege role at runtime; migrations
and seed-dev use an elevated role. You must create both before the
first migration apply.

### Why two roles

`blitz_api_app` has no `BYPASSRLS`, so the RLS policies defined in
migrations 0005 / 0010 / 0011 / 0012 actually evaluate. The existing
application-level `requireWorkspaceAccess` stays as the first line;
RLS is the defense-in-depth backstop.

`blitz_migrator` has `BYPASSRLS` so DDL + seed fixtures aren't
gated by the policies.

### One-time role bootstrap (run as the DB superuser)

```sql
-- Create the least-privilege runtime role. Migration 0012 also
-- creates this row (idempotent), but adding the LOGIN + password
-- has to happen outside the migration because passwords live in
-- a separate catalog and the migrator should never ship a default
-- secret.
CREATE ROLE blitz_api_app
  LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
  PASSWORD '<pick-a-local-password>';

-- Create the migrator role.
CREATE ROLE blitz_migrator
  LOGIN
  NOSUPERUSER CREATEDB NOCREATEROLE BYPASSRLS
  PASSWORD '<pick-another-local-password>';

-- Own nothing, but give access to the schema + default privileges
-- so new tables added by migrations are automatically readable /
-- writable by blitz_api_app.
GRANT USAGE ON SCHEMA public TO blitz_api_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO blitz_api_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO blitz_api_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO blitz_api_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO blitz_api_app;
```

If your existing dev DB uses a single `blitz` superuser, you can:

1. Reuse `blitz` as the migrator role (it already has BYPASSRLS).
   Set `MIGRATIONS_DATABASE_URL` to its URL.
2. Create `blitz_api_app` as above and point `DATABASE_URL` at it.

### Running migrations + seeding

```bash
pnpm --filter @simplesurface/api db:migrate    # uses MIGRATIONS_DATABASE_URL
pnpm --filter @simplesurface/api db:seed-dev   # uses MIGRATIONS_DATABASE_URL
```

Both commands gracefully fall back to `DATABASE_URL` if
`MIGRATIONS_DATABASE_URL` isn't set — useful for CI where only a
single URL is provisioned and RLS enforcement isn't under test.

### Verifying RLS is live

```sql
-- Connect as blitz_api_app (the runtime role).
psql "$DATABASE_URL"

-- Should return 0 (no session variables set → RLS rejects).
SELECT count(*) FROM canvas_states;

-- Inside a transaction with session vars set → should return the
-- dev workspace's canvas row.
BEGIN;
SELECT set_config('app.current_user_id', '00000000-0000-0000-0000-00000000d001', true);
SELECT set_config('app.current_org_id', '00000000-0000-0000-0000-00000000d003', true);
SELECT workspace_id FROM canvas_states;
COMMIT;
```

## Running the app

```bash
pnpm dev
# api → :8080, web → :3000
```

The web app's sign-in flow uses your Clerk dev instance; sign up
with a real email to go through the full flow, or use the
`x-test-user-id` header bypass in `curl` / test scripts to hit the
API directly under the seeded dev user id.

## Running the API tests when you don't have local Postgres up

A handful of API test files (`*-rls.test.ts`, `persistence.test.ts`,
`run-multi-turn.test.ts`, `moe-runs.test.ts`) require a live local
Postgres because they exercise RLS policies + multi-turn rehydration
end-to-end. They self-skip when `DATABASE_URL` is unset.

But: `apps/api/.env` ships a default `DATABASE_URL`, so dotenv loads
it even when your local Postgres isn't running, the gate evaluates
true, and the tests fail with `ECONNREFUSED 127.0.0.1:5432`.

Sprint 12.5c added a `SKIP_DB_TESTS=1` opt-out for this case:

```powershell
$env:SKIP_DB_TESTS="1"; pnpm --filter @simplesurface/api test
```

CI doesn't ship an `.env` file, so `DATABASE_URL` is naturally unset
and the gate skips cleanly without the flag.

## Deploying

Deployment configuration is not part of this repository. The API and web apps are ordinary
Node services (see each app's `Dockerfile`); run them on any container host with PostgreSQL
(pgvector), Redis and the environment variables listed in `.env.example`.
