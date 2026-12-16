-- Migration 0093: studio_unlock_requests — Studio lock manual-approval +
-- $24 one-time unlock (Sprint 4 / item A).
--
-- Flow: user requests -> CEO approves/denies in admin (manual gate; the
-- "check back in 3 hours" copy is UI-only expectation-setting, not a
-- timer enforced here) -> once approved, the user pays a $24 USD
-- one-time RazorPay order (kind='studio_unlock' on the existing
-- `payments` table) -> the verified webhook/confirm settlement flips
-- this row to 'paid', which IS the permanent entitlement. There is no
-- separate boolean column anywhere: "does this user have a
-- studio_unlock_requests row with status='paid'?" is the single source
-- of truth for every server-side entitlement check.
--
-- Status machine: pending -> approved -> paid
--                          -> denied (terminal for that row; a fresh
--                             request can be filed afterwards)
--
-- Privilege model (mirrors payments, migration 0052):
--   - The requester (runtime role, under withRLS) may SELECT + INSERT
--     their OWN row. They never transition status — only adminDb
--     (approve/deny) and the signature-verified payment settlement
--     path (-> paid) do that, both via adminDb (BYPASSRLS).
--   - No UPDATE/DELETE policy for the runtime role.
--
-- Idempotency: at most one non-denied row per user (partial unique
-- index) so a user can't stack duplicate pending/approved/paid rows.
--
-- Erasure/retention (lib/erase-user.ts ERASURE_TABLE_COVERAGE): RETAINED,
-- like `payments` / `admin_audit_log` / `admin_impersonation_sessions` —
-- this row is a financial + approval-decision record (the $24 charge
-- trail and who approved it), not user content. `eraseUser` tombstones
-- the users row in place rather than deleting it, so the plain (no
-- ON DELETE) FK below stays valid against the tombstone, matching every
-- other retained-record table.
--
-- Note: no razorpay_order_id/razorpay_payment_id columns here — those
-- live on `payments` (kind='studio_unlock'), keyed by user_id. Settlement
-- (fulfillStudioUnlockByOrderId) matches the request row by
-- (user_id, status='approved') off the payments row it just claimed,
-- which the "at most one non-denied row per user" index below makes
-- unambiguous. Keeping RazorPay ids only on `payments` means this
-- table's runtime-role grant never needs an UPDATE (the order route
-- never writes here), matching payments' own SELECT+INSERT-only model.
CREATE TABLE IF NOT EXISTS studio_unlock_requests (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                UUID NOT NULL REFERENCES users(id),

  status                 TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'approved', 'denied', 'paid')),

  requested_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at             TIMESTAMPTZ,
  decided_by_user_id     UUID REFERENCES users(id),
  admin_note             TEXT,
  paid_at                TIMESTAMPTZ,

  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- At most one non-denied (pending/approved/paid) row per user.
CREATE UNIQUE INDEX IF NOT EXISTS studio_unlock_requests_user_live_uidx
  ON studio_unlock_requests (user_id)
  WHERE status <> 'denied';

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS studio_unlock_requests_status_idx
  ON studio_unlock_requests (status, requested_at);

--> statement-breakpoint

-- ── RLS ────────────────────────────────────────────────────────────
ALTER TABLE studio_unlock_requests ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE studio_unlock_requests FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'studio_unlock_requests'
      AND policyname = 'studio_unlock_requests_select'
  ) THEN
    CREATE POLICY studio_unlock_requests_select ON studio_unlock_requests
      FOR SELECT
      USING (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'studio_unlock_requests'
      AND policyname = 'studio_unlock_requests_insert'
  ) THEN
    CREATE POLICY studio_unlock_requests_insert ON studio_unlock_requests
      FOR INSERT
      WITH CHECK (user_id = app_current_user_id());
  END IF;
END
$$;

--> statement-breakpoint

-- No UPDATE/DELETE policy: status transitions (approve/deny/paid) only
-- happen via adminDb (BYPASSRLS) — the admin approve/deny routes and
-- the signature-verified payment settlement path.
GRANT SELECT, INSERT ON studio_unlock_requests TO blitz_api_app;

--> statement-breakpoint

-- Extend the payments.kind CHECK (migration 0052) to accept the new
-- 'studio_unlock' kind — a $24 one-time charge that grants NO credits
-- (see routes/studio-unlock); the entitlement lives on
-- studio_unlock_requests.status, never the credit ledger.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_kind_check;

--> statement-breakpoint

ALTER TABLE payments ADD CONSTRAINT payments_kind_check
  CHECK (kind IN ('topup', 'subscription', 'studio_unlock'));
