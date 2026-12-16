-- Migration 0107: 30-day share expiry with reactivation — reader-polish
-- brief §2.
--
-- Two nullable columns on document_shares:
--   last_viewed_at  — set on every public view (GET /public/shares/:token,
--                     the same UPDATE that already bumps view_count — no
--                     extra query). The expiry clock reads THIS column,
--                     not created_at, so an actively-used link never dies
--                     mid-use.
--   expired_at      — set by the sweep (routes/internal/sweep-expired-
--                     shares.ts) when a share goes 30 days with no view.
--                     Deliberately a SEPARATE column from revoked_at:
--                     expired is automatic and reversible (clearing it
--                     makes the recipient's EXISTING url work again,
--                     since token_hash never changes and is never
--                     touched by expiry); revoked is deliberate and
--                     permanent. The two states must never be conflated
--                     — reactivate must refuse a revoked row (see
--                     POST /documents/:documentId/shares/:shareId/reactivate).
--
-- Backward compatibility: both columns are additive, nullable, with no
-- default and no backfill. Every existing document_shares row gets NULL
-- for both — indistinguishable from "never viewed, never expired" until
-- the next public view or the next sweep run, which is the correct
-- initial state (nothing was viewed or swept before this migration
-- existed). Safe against the currently-running release.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS; re-running on a caught-up DB is
-- a no-op.

ALTER TABLE document_shares ADD COLUMN IF NOT EXISTS last_viewed_at timestamptz;

--> statement-breakpoint

ALTER TABLE document_shares ADD COLUMN IF NOT EXISTS expired_at timestamptz;
