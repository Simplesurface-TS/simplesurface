-- Migration 0052: payments — RazorPay top-up records (Phase 4).
--
-- One row per attempted credit purchase. Created (status='created')
-- when the user starts checkout (we mint a RazorPay order); flipped to
-- 'paid' by the verified `/webhooks/razorpay` handler, which then
-- grants `credits` to the buyer's account. The credits figure is set
-- SERVER-SIDE at order time from the pack price table — never read from
-- the webhook payload — so a forged amount can't inflate a grant even
-- if a signature somehow validated.
--
-- Idempotency: razorpay_order_id is UNIQUE, and the webhook no-ops when
-- the row is already 'paid' (RazorPay re-delivers webhooks). The
-- ledger_id back-link records which credit_ledger 'topup' entry settled
-- this payment.
--
-- Privilege model:
--   - The buyer (runtime role, under withRLS) may SELECT + INSERT their
--     OWN rows (RLS by user_id = app_current_user_id()). They never
--     UPDATE status — only the webhook does, via adminDb (BYPASSRLS),
--     since the webhook is unauthenticated (signature IS the auth) and
--     has no user session to scope RLS from.
--   - No UPDATE/DELETE policy for the runtime role.

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id UUID NOT NULL REFERENCES users(id),
  -- The credit account credited on success. Resolved at order time.
  account_id UUID NOT NULL REFERENCES credit_accounts(id) ON DELETE CASCADE,

  -- 'topup' (one-time pack) | 'subscription' (recurring; reserved for
  -- the keys-dependent subscription flow).
  kind TEXT NOT NULL CHECK (kind IN ('topup', 'subscription')),
  -- Top-up pack id ('small'|'medium'|'large'); NULL for subscriptions.
  pack TEXT,

  -- Credits to grant on success (server-set from the price table).
  credits INTEGER NOT NULL,
  -- Charge amount in the currency's MINOR unit (paise / cents).
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),

  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),

  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  -- The credit_ledger 'topup' entry that settled this payment (set when
  -- status flips to 'paid'). Back-link for audit + double-grant guard.
  ledger_id UUID,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE INDEX payments_user_created_idx ON payments (user_id, created_at DESC);

--> statement-breakpoint

-- ── RLS ────────────────────────────────────────────────────────────
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY payments_select ON payments
  FOR SELECT
  USING (user_id = app_current_user_id());

--> statement-breakpoint

CREATE POLICY payments_insert ON payments
  FOR INSERT
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

-- No UPDATE/DELETE policy: status transitions happen only via adminDb
-- (BYPASSRLS) in the signature-verified webhook. Runtime role grant is
-- SELECT + INSERT only.
GRANT SELECT, INSERT ON payments TO blitz_api_app;
