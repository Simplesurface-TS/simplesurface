-- Sprint M5 ($-3) — recurring subscription rail: carry-over credit buckets.
--
-- Per-grant bucket rows backing the carry-over model (PRICING LOCKED
-- 2026-07-11, D2): Pro + Pro Max unused monthly bundle credits roll for 2
-- months then lapse; Individual stays use-it-or-lose-it (0-month carry).
--
-- credit_accounts.bundle_balance_credits / topup_balance_credits (0086)
-- stay the fast, RLS-readable cached totals the run gate reads every
-- request. This table is what makes "which generation is about to lapse"
-- answerable, so a lapse can claw back EXACTLY the right amount instead of
-- the whole bundle. One row per subscription-cycle grant.
--
-- expires_at = granted_at + (tier's carryOverMonths + 1) months — the "+1"
-- is the grant's own cycle month before any carry starts. 0-month carry
-- (Individual) => valid ~1 month (matches the pre-existing reset-each-
-- cycle behavior); 2-month carry (Pro/Pro Max) => valid ~3 months total.
-- See apps/api/src/lib/credits/tier-registry.ts (carryOverMonths) and
-- apps/api/src/lib/credits/bundle-grants.ts (the consuming/sweeping logic).
--
-- Spend consumes oldest-expiring-first (FIFO) via consumeBundleGrants;
-- sweepExpiredBundleGrants zeroes out + claws back anything past
-- expires_at, run inline on every debit + every gate-check, plus a daily
-- cron backstop for accounts that never transact (mirrors the accepted
-- latency of the lapse-downgrade reaper — see subscription.ts
-- downgradeLapsedSubscriptions). Accounts with zero rows here (trial /
-- free / never-subscribed) are completely unaffected — debitAccountCredits
-- and getAccountGateState fall through to the exact pre-existing
-- flat-column arithmetic when this table has nothing for the account.

CREATE TABLE bundle_credit_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  account_id UUID NOT NULL REFERENCES credit_accounts(id) ON DELETE CASCADE,

  -- The paid tier this grant was made at (audit trail only — a tier
  -- change doesn't retroactively touch prior grant rows).
  tier TEXT NOT NULL,

  credits_granted INTEGER NOT NULL,
  credits_remaining INTEGER NOT NULL,

  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CHECK (credits_granted >= 0),
  CHECK (credits_remaining >= 0),
  CHECK (credits_remaining <= credits_granted)
);

--> statement-breakpoint

-- FIFO-by-expiry consumption (consumeBundleGrants) and the sweep
-- (sweepExpiredBundleGrants) both scan "this account's live (unexpired or
-- expired-but-unswept, non-zero) grants" — a single partial index on the
-- live subset keeps both cheap even as history accumulates.
CREATE INDEX bundle_credit_grants_account_expiry_idx
  ON bundle_credit_grants (account_id, expires_at)
  WHERE credits_remaining > 0;

--> statement-breakpoint

-- ── RLS ────────────────────────────────────────────────────────────
ALTER TABLE bundle_credit_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE bundle_credit_grants FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Same ownership predicate as credit_accounts (0051). The runtime role
-- may SELECT + UPDATE (consume/sweep) only grants on its OWN account —
-- debitAccountCredits and getAccountGateState run under RLS in the hot
-- path, so this table must be readable/writable there. No INSERT/DELETE
-- policy: grants are created ONLY by the privileged subscription-charge
-- path (BYPASSRLS adminDb), mirroring how 'topup'/'reset' credit_ledger
-- kinds are BYPASSRLS-only writes.
CREATE POLICY bundle_credit_grants_select ON bundle_credit_grants
  FOR SELECT
  USING (
    account_id IN (
      SELECT ca.id FROM credit_accounts ca
      WHERE (ca.owner_type = 'user' AND ca.owner_id = app_current_user_id())
         OR (ca.owner_type = 'org' AND ca.owner_id = app_current_org_id())
    )
  );

--> statement-breakpoint

CREATE POLICY bundle_credit_grants_update ON bundle_credit_grants
  FOR UPDATE
  USING (
    account_id IN (
      SELECT ca.id FROM credit_accounts ca
      WHERE (ca.owner_type = 'user' AND ca.owner_id = app_current_user_id())
         OR (ca.owner_type = 'org' AND ca.owner_id = app_current_org_id())
    )
  )
  WITH CHECK (
    account_id IN (
      SELECT ca.id FROM credit_accounts ca
      WHERE (ca.owner_type = 'user' AND ca.owner_id = app_current_user_id())
         OR (ca.owner_type = 'org' AND ca.owner_id = app_current_org_id())
    )
  );

--> statement-breakpoint

GRANT SELECT, UPDATE ON bundle_credit_grants TO blitz_api_app;

--> statement-breakpoint

-- New credit_ledger kinds for the carry-over model (same DROP/ADD CHECK
-- widening pattern as 0098/0099):
--   'cycle_grant'           — a tier-aware subscription-cycle credit grant
--                             (grantTierCycleCredits). Records the amount
--                             GRANTED this cycle (a signed delta), unlike
--                             the legacy 'reset' kind which recorded the
--                             absolute post-reset bundle size — 'reset'
--                             is retained for its historical rows and any
--                             future non-carry-over reset path, but
--                             recordSubscriptionCharge now writes
--                             'cycle_grant' instead.
--   'bundle_carryover_lapse' — credits clawed back by
--                             sweepExpiredBundleGrants when a carried-over
--                             grant's expires_at passes unspent. Distinct
--                             from 'lapse_downgrade' (0099), which is the
--                             whole-bundle clawback on subscription
--                             cancellation — this is the narrower,
--                             per-grant carry-over expiry on an otherwise
--                             live subscription.
ALTER TABLE credit_ledger
  DROP CONSTRAINT IF EXISTS credit_ledger_kind_check;

ALTER TABLE credit_ledger
  ADD CONSTRAINT credit_ledger_kind_check
  CHECK (kind IN ('grant', 'debit', 'refund', 'topup', 'reset', 'adjustment', 'admin_grant', 'lapse_downgrade', 'cycle_grant', 'bundle_carryover_lapse'));
