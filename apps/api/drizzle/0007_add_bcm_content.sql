-- Migration 0007: Add content_bcm column for Blitz Content Model.
--
-- Pass 9 Phase 3: purely additive schema change. Adds a nullable
-- jsonb column `content_bcm` to the documents table. Existing
-- `content` (Slate AST) stays untouched.
--
-- Subsequent phases will:
--   Phase 4: backend dual-writes on save — converts Slate→BCM and
--            stores both columns (failures log but don't block the
--            Slate save).
--   Phase 5: backfill script reads every existing content, converts
--            to BCM, writes content_bcm. Idempotent (safe to re-run).
--   Phase 6: frontend starts reading content_bcm (with content as
--            fallback for any row not yet backfilled).
--   (future): once content_bcm is universally populated and read, a
--             later migration drops the `content` column.
--
-- No backfill in THIS migration. Running this is safe and fast
-- regardless of the size of the documents table because PostgreSQL
-- adds a nullable column with no default as a metadata-only op
-- (instant even on large tables).
--
-- No RLS policy changes — the existing documents_* policies from
-- migration 0005 cover the whole row including any new columns, so
-- this column inherits the same workspace-membership gating.

ALTER TABLE "documents" ADD COLUMN "content_bcm" jsonb;

--> statement-breakpoint

COMMENT ON COLUMN "documents"."content_bcm" IS
  'Blitz Content Model (BCM) representation of the document. '
  'Canonical source after Pass 9 backfill + switchover completes. '
  'Nullable during the expand phase; populated for every row before '
  'the frontend is cut over to read from it.';
