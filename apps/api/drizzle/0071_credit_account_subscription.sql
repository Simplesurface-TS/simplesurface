-- Migration 0071: subscription fulfillment — bind a RazorPay subscription
-- to a credit account.
--
-- Go-live blocker #1 (audit 2026-06-15): paying for the $20/mo individual
-- plan delivered nothing — no code flipped plan→individual or granted the
-- 300 monthly credits, and recurring billing was unwired. This adds the
-- columns the RazorPay subscription webhook needs to:
--   - remember which RazorPay subscription funds this account
--     (razorpay_subscription_id),
--   - track its lifecycle (subscription_status: created / authenticated /
--     active / pending / halted / cancelled / completed — RazorPay's
--     subscription states, stored verbatim),
--   - know when the current paid cycle ends so the UI can show
--     "renews / lapses on" and a lapse can revert the plan at period end
--     (subscription_current_period_end).
--
-- No GRANT needed: 0051 granted SELECT, INSERT, UPDATE on credit_accounts
-- to blitz_api_app at the TABLE level, which covers future columns. The
-- subscription columns are written only by the webhook via the BYPASSRLS
-- admin handle, but the runtime role can read them (e.g. the usage page),
-- which the table-level SELECT already permits. The existing RLS row
-- policies apply unchanged.

ALTER TABLE credit_accounts
  ADD COLUMN razorpay_subscription_id TEXT,
  ADD COLUMN subscription_status TEXT,
  ADD COLUMN subscription_current_period_end TIMESTAMPTZ;

-- One credit account per RazorPay subscription. Partial (the column is
-- NULL for trial / top-up-only accounts) so it constrains only funded
-- accounts. Also lets the webhook resolve account-by-subscription on the
-- charged/halted events without a full scan.
CREATE UNIQUE INDEX IF NOT EXISTS credit_accounts_subscription_uidx
  ON credit_accounts (razorpay_subscription_id)
  WHERE razorpay_subscription_id IS NOT NULL;

-- Per-charge idempotency for subscription cycle grants. Each
-- `subscription.charged` webhook carries a unique RazorPay payment id;
-- the fulfillment inserts one `payments` row per charge keyed on it, so a
-- re-delivered webhook hits this unique index and no-ops (never a
-- double-grant of the 300-credit cycle bundle). Partial because top-up
-- rows are created BEFORE the payment id exists (NULL until settled), and
-- multiple NULLs must be allowed. A non-partial unique would also (wrongly)
-- collide all those NULLs.
CREATE UNIQUE INDEX IF NOT EXISTS payments_razorpay_payment_id_uidx
  ON payments (razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;
