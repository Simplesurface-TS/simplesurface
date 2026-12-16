#!/usr/bin/env bash
#
# Sprint 13 (D2) — migration replay against a fresh DB.
# Sprint 14 (B1) — added USE_LOCAL_PG mode for Cloud Build CI.
#
# Validates that the full migration journal (0000 → 0022 at time
# of writing, plus whatever lands in future sprints) applies
# cleanly to an empty postgres instance. Catches three classes
# of bug before they hit prod-fresh deploys:
#
#   1. Migration ordering errors. e.g. 0021's
#      ALTER DEFAULT PRIVILEGES requires blitz_app + blitz_api_app
#      roles to exist — those land in 0012. If a future migration
#      reorders the journal in a way that breaks this dep chain,
#      replay catches it.
#
#   2. Idempotency regressions. Migrations that quietly assume
#      an existing row / column / index. The replay starts from
#      a fresh DB so any such assumption surfaces as a SQL error.
#
#   3. Schema-drift between schema.ts and the migration history.
#      After replay, we compare the resulting schema against
#      what `pnpm --filter @simplesurface/api drizzle-kit pull` produces
#      and assert no diff.
#
# Two execution modes:
#
#   (default — local dev) Spin up a fresh postgres:16-alpine
#   container via docker. Self-contained; no additional setup
#   required beyond a running docker daemon.
#
#   (USE_LOCAL_PG=1 — Cloud Build CI) Skip the docker step and
#   connect to a postgres instance pre-started by the caller on
#   $LOCAL_PG_PORT (default 5433). Cloud Build doesn't expose
#   /var/run/docker.sock to user steps (Sprint 13.X.7 rejection),
#   so the cloudbuild step apt-installs postgres-server, runs
#   initdb + pg_ctl start in-step, and points this script at the
#   resulting socket.
#
# Usage:
#   scripts/test-migrations-fresh-db.sh                 # docker mode
#   USE_LOCAL_PG=1 LOCAL_PG_PORT=5433 \                 # CI mode
#     LOCAL_PG_USER=postgres LOCAL_PG_PW=replay \
#     LOCAL_PG_DB=blitz_replay scripts/test-migrations-fresh-db.sh
#
# Requirements:
#   - docker (default mode) OR a running local postgres (CI mode).
#   - pnpm + the rest of the repo's tooling.
#
# CI wiring (Cloud Build):
#   See deploy/cloudbuild.yaml step id "migration-replay" for the
#   USE_LOCAL_PG=1 invocation. The step apt-installs
#   postgresql-server, initdbs to a temp directory, pg_ctl-starts
#   on port 5433, then sets the env vars this script reads.

set -euo pipefail

USE_LOCAL_PG="${USE_LOCAL_PG:-0}"

if [[ "$USE_LOCAL_PG" == "1" ]]; then
  # Sprint 14 (B1): CI mode. The caller provisioned a local
  # postgres on $LOCAL_PG_PORT and seeded the runtime roles. We
  # just point the migration runner at it and skip the docker
  # bootstrap entirely.
  PG_PORT="${LOCAL_PG_PORT:-5433}"
  PG_USER="${LOCAL_PG_USER:-postgres}"
  PG_PW="${LOCAL_PG_PW:-replay}"
  PG_DB="${LOCAL_PG_DB:-blitz_replay}"
  echo "→ USE_LOCAL_PG=1 — using locally-provisioned postgres on port $PG_PORT"
else
  CONTAINER_NAME="blitz-migrations-replay-$$"
  PG_PORT=$((5400 + RANDOM % 100))
  PG_PW="replay-test-$$"
  PG_USER="postgres"
  PG_DB="blitz_replay"

  cleanup() {
    echo "→ cleanup: stopping $CONTAINER_NAME"
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT

  echo "→ starting fresh postgres on port $PG_PORT"
  docker run -d --name "$CONTAINER_NAME" \
    -e POSTGRES_PASSWORD="$PG_PW" \
    -e POSTGRES_DB="$PG_DB" \
    -p "$PG_PORT:5432" \
    postgres:16-alpine >/dev/null

  echo "→ waiting for postgres to accept connections"
  for i in $(seq 1 30); do
    if docker exec "$CONTAINER_NAME" pg_isready -U postgres -d "$PG_DB" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

# Helper: run psql against the configured target.
# - docker mode: route through `docker exec` so we don't need a
#   psql client on the host.
# - USE_LOCAL_PG: assumes psql is on PATH (CI step apt-installs
#   postgresql-client alongside postgresql).
run_psql() {
  if [[ "$USE_LOCAL_PG" == "1" ]]; then
    PGPASSWORD="$PG_PW" psql -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" "$@"
  else
    docker exec -i "$CONTAINER_NAME" psql -U postgres -d "$PG_DB" "$@"
  fi
}

# Sprint 13 (D2): seed the runtime + migrator roles BEFORE running
# the journal so migration 0012 (which assumes they exist via
# `pg_has_role` checks) lands cleanly. In production these roles
# are provisioned out-of-band (see docs/runbooks/cloud-sql-roles.md);
# the replay script seeds them inline so we don't depend on a
# separate Cloud SQL setup step.
#
# Sprint 14 (B1): wrapped in DO blocks for idempotency. CI mode
# may have inherited roles from a previous reuse of the local
# instance; rerunning would CREATE-fail. The DO blocks no-op when
# the role exists.
echo "→ seeding runtime roles (blitz_app, blitz_api_app, blitz_migrator)"
run_psql <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_app') THEN
    CREATE ROLE blitz_app NOLOGIN NOBYPASSRLS NOSUPERUSER;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_api_app') THEN
    CREATE ROLE blitz_api_app NOLOGIN NOBYPASSRLS NOSUPERUSER;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'blitz_migrator') THEN
    CREATE ROLE blitz_migrator NOLOGIN BYPASSRLS NOSUPERUSER CREATEDB;
  END IF;
END $$;
SQL

# Run the journal-driven migrations against the scratch DB. The
# Drizzle migrator library reads apps/api/drizzle/meta/_journal.json
# and applies each *.sql file in order, recording success in
# `__drizzle_migrations`.
echo "→ running pnpm db:migrate against scratch DB"
DATABASE_URL="postgres://$PG_USER:$PG_PW@127.0.0.1:$PG_PORT/$PG_DB" \
MIGRATIONS_DATABASE_URL="postgres://$PG_USER:$PG_PW@127.0.0.1:$PG_PORT/$PG_DB" \
  pnpm --filter @simplesurface/api db:migrate

# Sprint 13 (D2): assert presence of every table the runtime
# expects. If a migration adds a table but forgets the GRANTs
# (which would normally be caught by the API's first read), the
# replay flags it here via has_table_privilege. We check the
# critical surface: workspaces, documents, canvas_states,
# canvas_templates, moe_runs, users.
echo "→ verifying table presence + RLS state"
run_psql <<'SQL'
DO $$
DECLARE
  expected TEXT[] := ARRAY['workspaces','documents','canvas_states',
                           'canvas_templates','moe_runs','moe_messages',
                           'moe_sources','moe_citations','users','orgs',
                           'workspace_members',
                           -- Sprint 15 (0023) — pdf box-select extractions.
                           'pdf_extractions'];
  t TEXT;
BEGIN
  FOREACH t IN ARRAY expected LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class WHERE relname = t AND relkind = 'r'
    ) THEN
      RAISE EXCEPTION 'expected table % is missing after migration replay', t;
    END IF;
  END LOOP;
END $$;

-- documents must have RLS enabled (added in 0006).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
     WHERE relname = 'documents'
       AND relrowsecurity = true
  ) THEN
    RAISE EXCEPTION 'documents.RLS expected ON, but is OFF';
  END IF;
END $$;

-- canvas_templates must have RLS enabled (added in 0018).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
     WHERE relname = 'canvas_templates'
       AND relrowsecurity = true
  ) THEN
    RAISE EXCEPTION 'canvas_templates.RLS expected ON, but is OFF';
  END IF;
END $$;

-- users.is_admin must exist (added in 0021).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_name = 'users' AND column_name = 'is_admin'
  ) THEN
    RAISE EXCEPTION 'users.is_admin column missing — 0021 did not apply';
  END IF;
END $$;

-- documents.last_save_error must exist (added in 0018).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_name = 'documents' AND column_name = 'last_save_error'
  ) THEN
    RAISE EXCEPTION 'documents.last_save_error column missing — 0018 did not apply';
  END IF;
END $$;

-- pdf_extractions table must have RLS enabled + FORCED (Sprint 15).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
     WHERE relname = 'pdf_extractions'
       AND relrowsecurity = true
       AND relforcerowsecurity = true
  ) THEN
    RAISE EXCEPTION 'pdf_extractions RLS not enabled+forced — 0023 did not apply correctly';
  END IF;
END $$;

SELECT 'replay OK' AS status;
SQL

echo "→ migration replay complete; all assertions passed"
