-- Sprint M3-E (E1) — widen credit_ledger.kind CHECK to add 'lapse_downgrade'.
--
-- The lapse-downgrade reaper (downgradeLapsedSubscriptions,
-- lib/credits/subscription.ts) clears a cancelled/halted subscriber's
-- unused bundle credits when it reverts their plan to 'free'. That's a
-- distinct event from a routine ops 'adjustment' or a cycle 'reset', so
-- it gets its own ledger kind — the same reasoning as migration 0098's
-- 'admin_grant' (E2, merged first — this migration stacks on top of it).

ALTER TABLE credit_ledger
  DROP CONSTRAINT IF EXISTS credit_ledger_kind_check;

ALTER TABLE credit_ledger
  ADD CONSTRAINT credit_ledger_kind_check
  CHECK (kind IN ('grant', 'debit', 'refund', 'topup', 'reset', 'adjustment', 'admin_grant', 'lapse_downgrade'));
