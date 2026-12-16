-- Migration 0125: move existing personal trial accounts to pay as you go
-- (Joshua's decision, 21 Oct 2026; follows launch blocker 2).
--
-- New accounts have been 'payg' since launch/no-trial. This moves the
-- accounts still on the retired 14-day trial:
--   plan 'trial' → 'payg', trial_ends_at → NULL.
-- Balances are NOT touched (every bucket keeps what it holds), and
-- has_purchased is unchanged.
--
-- The day-15 lock has no stored flag: it is computed from plan='trial'
-- plus a past trial_ends_at (lib/credits/enforcement.ts isTrialExpired),
-- so this is what unlocks an account locked only by the trial clock.
-- Anything else that stops a run is left as it is:
--   - a balance at or below zero still blocks (out_of_budget);
--   - an account whose owner is deleted or pending erasure (users.deleted_at)
--     is skipped, so the erasure path sees it unchanged;
--   - ORGANISATION-owned accounts are left exactly as they are (review M5;
--     decision 7 Oct 2026: "Firm accounts stay as they are"). Count them
--     with: SELECT count(*) FROM credit_accounts WHERE plan='trial' AND owner_type='org';
-- There is no admin suspension in the schema today; if one is added, it
-- lives outside credit_accounts.plan and this migration cannot touch it.
--
-- Data only, idempotent: a re-run matches no rows (no personal 'trial' left).

UPDATE credit_accounts ca
SET plan = 'payg',
    trial_ends_at = NULL,
    updated_at = now()
WHERE ca.plan = 'trial'
  AND ca.owner_type = 'user'
  AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = ca.owner_id AND u.deleted_at IS NOT NULL
  );
