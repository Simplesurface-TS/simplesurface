-- Migration 0025: workspace_facts embedding column (pgvector).
--
-- Sprint 16 Phase 1 §3.13 — adds the pgvector column that Sprint 17's
-- eval harness will populate with 1536-dim embeddings for contradiction
-- detection across the bi-temporal fact store.
--
-- Sprint 16 explicitly does NOT:
--   * generate embeddings (no worker; no upsert path)
--   * create an HNSW or ivfflat index (avoid the build cost on the
--     empty column; Sprint 17 adds the index after backfill)
--   * read/write the column from skill code (the column is dormant
--     until Sprint 17)
--
-- Why ship the column now: schema migrations against a populated
-- workspace_facts table are expensive to coordinate later. Adding
-- a nullable column to an empty table is free; doing the same after
-- workspace_facts has accumulated millions of rows requires off-hours
-- DDL coordination. Sprint 16's "stage 1" is the column; Sprint 17's
-- "stage 2" is generation + index + read paths.
--
-- pgvector requirements:
--   - Cloud SQL Postgres 15+ supports pgvector. CREATE EXTENSION
--     requires SUPERUSER on standard Postgres but Cloud SQL
--     allows it for the admin role + roles with cloudsql.iam_user_admin.
--   - blitz_migrator (the role used by db:migrate) has CREATEDB but
--     not SUPERUSER. On Cloud SQL, CREATE EXTENSION vector is
--     allowed for non-superuser roles when the extension is on the
--     allowlist (vector is on the Cloud SQL allowlist as of 2024).
--   - On the local replay (CI), the postgres-15 container's default
--     role is SUPERUSER (auth-host=trust per cloudbuild.yaml step 2),
--     so CREATE EXTENSION succeeds. If a future replay environment
--     uses a non-SUPERUSER role, this migration will fail loudly with
--     "permission denied to create extension" — the right surface for
--     a permissions issue.
--
-- Idempotency: CREATE EXTENSION IF NOT EXISTS + ADD COLUMN IF NOT
-- EXISTS. Re-running on a caught-up DB is a no-op.

-- ────────────────────────────────────────────────────────────────
-- pgvector extension
-- ────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS vector;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- workspace_facts.embedding
-- ────────────────────────────────────────────────────────────────
--
-- 1536 dims matches OpenAI's text-embedding-3-small + ada-002. The
-- choice between 1536 and 3072 is made at Sprint 17 wiring time;
-- 1536 is the conservative default that fits both common embedding
-- models without truncation and keeps the row footprint reasonable
-- (~6KB per fact at 4 bytes/float32, vs 12KB at 3072).
--
-- Nullable: existing rows + skill-written rows in Phase 2/3/4 don't
-- yet have embeddings; Sprint 17's backfill worker fills them in.
-- A NOT NULL constraint with a backfill cutover would couple the
-- two sprints unnecessarily.

ALTER TABLE workspace_facts
  ADD COLUMN IF NOT EXISTS embedding vector(1536);

--> statement-breakpoint

-- Sprint 17 follow-up (NOT in this migration):
--   - Backfill embeddings for existing rows via a Trigger.dev task
--     that batches OpenAI text-embedding-3-small calls.
--   - CREATE INDEX workspace_facts_embedding_hnsw ON workspace_facts
--       USING hnsw (embedding vector_cosine_ops)
--       WITH (m = 16, ef_construction = 64);
--     Build cost: ~5ms/row at 1M rows = 5000s. Schedule off-hours.
--   - Read path: the eval harness queries
--       SELECT id, claim
--       FROM workspace_facts
--       WHERE embedding <-> $1 < 0.3
--       ORDER BY embedding <-> $1
--       LIMIT 5;
--     to surface near-duplicates that disagree → eval contradiction
--     scoring per Sprint 17 plan.
