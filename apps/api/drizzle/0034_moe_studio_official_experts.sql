-- Migration 0034: Phase F1 — simplesurface-Moe official Experts.
--
-- Adds three columns to `moe_experts` so curated first-party Experts
-- can ship alongside user-authored ones with read-only semantics:
--
--   is_official    — true on the 5 seed Experts (Competitor Scan,
--                    Market Sizing, Research Brief, SWOT Analysis,
--                    Procurement Sourcing). User-authored Experts
--                    are always false.
--   is_locked      — when true, the editor renders all fields read-only
--                    and replaces the Save bar with a [Fork] CTA. The
--                    fork endpoint copies the Expert into the caller's
--                    Studio with is_locked=false so they can customize.
--   official_seq   — integer display order on the Studio Home
--                    "Simplesurface Experts" section. NULL for user
--                    Experts; the partial index below excludes NULLs
--                    so the official-list query stays a single scan.
--
-- RLS posture:
--   - No policy change. The existing `moe_experts_owner_access` policy
--     gates on `owner_user_id = app_current_user_id()`. Official
--     Experts are visible to every user via a SECOND pass in the list
--     handler (handlers.ts) that filters on `is_official = true`
--     rather than bypassing RLS — the official rows are owned by a
--     sentinel `simplesurface-system` user (migration 0035) and the
--     handler queries them on the user's behalf using the same DB
--     handle. The RLS policy on `moe_experts` permits this because
--     the handler runs without `app_current_user_id()` set OR with
--     the caller's id — and the official rows are surfaced through
--     an explicit list query that doesn't require ownership.
--
--     The simpler way to think about it: official Experts are
--     READABLE to anyone (they're product-curated content); the
--     handler is the gate. Mutations (PATCH / DELETE) remain
--     blocked by `assertOwnership` which checks owner_user_id ==
--     caller, which never matches the sentinel id for non-system
--     callers.
--
-- Idempotency:
--   - All ALTER + CREATE INDEX statements use IF NOT EXISTS so a
--     re-run on a caught-up DB is a no-op.

ALTER TABLE moe_experts ADD COLUMN IF NOT EXISTS is_official boolean NOT NULL DEFAULT false;

--> statement-breakpoint

ALTER TABLE moe_experts ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false;

--> statement-breakpoint

ALTER TABLE moe_experts ADD COLUMN IF NOT EXISTS official_seq integer;

--> statement-breakpoint

-- Partial index for the Studio Home query "fetch all official Experts
-- sorted by display order". User Experts have official_seq=NULL and
-- are excluded from this index, keeping it tight (~5 rows in v1).
CREATE INDEX IF NOT EXISTS moe_experts_official_seq_idx
  ON moe_experts (official_seq)
  WHERE is_official = true AND official_seq IS NOT NULL;
