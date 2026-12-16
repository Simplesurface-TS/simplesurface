-- Migration 0072: USD cost-budget columns on credit_accounts.
--
-- Phase: metering rework increment 1 (meter swap, flag-dark).
--
-- The billing model is moving from abstract "credits" (fixed per-skill
-- burn cost) to a real USD cost budget: a run consumes exactly the tokens
-- it costs, metered against a USD allowance. `credit_ledger.cost_usd`
-- already records the real per-run COGS; these columns give the ACCOUNT a
-- parallel USD balance so the cost meter has somewhere to draw from.
--
-- Additive + parallel to the existing credit columns: the credit columns
-- remain the governing balance until `METERING_MODE=cost` is flipped and
-- validated (a later increment retires the credit columns). No behaviour
-- change ships with this migration — it only adds storage.
--
-- numeric(14,6) mirrors credit_ledger.cost_usd exactly (same precision/
-- scale), so account-level sums and per-row costs never drift on rounding.
-- credit_accounts is NOT under FORCE ROW LEVEL SECURITY (migration 0012),
-- and the runtime role's grants are table-level, so new columns inherit
-- DML automatically — no GRANT statement required.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS so a re-run on an env that already
-- has the columns is a no-op.

--> statement-breakpoint

ALTER TABLE credit_accounts
  ADD COLUMN IF NOT EXISTS balance_cost_usd numeric(14, 6) NOT NULL DEFAULT 0;

--> statement-breakpoint

ALTER TABLE credit_accounts
  ADD COLUMN IF NOT EXISTS granted_cost_usd numeric(14, 6) NOT NULL DEFAULT 0;

--> statement-breakpoint

ALTER TABLE credit_accounts
  ADD COLUMN IF NOT EXISTS spent_cost_usd numeric(14, 6) NOT NULL DEFAULT 0;

--> statement-breakpoint

ALTER TABLE credit_accounts
  ADD COLUMN IF NOT EXISTS monthly_grant_cost_usd numeric(14, 6) NOT NULL DEFAULT 0;
