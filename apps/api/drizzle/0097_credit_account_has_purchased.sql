-- M1-A (paid-but-blocked trap) — a durable "has ever purchased" flag on
-- the credit account.
--
-- The enforce-mode run gate fires the trial TIME-expiry hard-stop on
-- plan='trial' before the balance check. A top-up moves balances but
-- never flips plan/trialEndsAt, so an expired trial that BOUGHT credits
-- stayed 402-blocked forever. The gate must exempt a purchaser from the
-- trial TIME gate (they are still stopped by the balance<=0 gate).
--
-- The purchase signal has to be readable BY THE RUNTIME ROLE AT THE GATE,
-- which runs under RLS. The credit_ledger 'topup' row is the source of
-- truth, but the runtime never reads credit_ledger under RLS anywhere
-- (every ledger read is via the BYPASSRLS adminDb), so a correlated
-- ledger EXISTS at the gate is an untrusted path. credit_accounts, by
-- contrast, is read at the gate every run (the balance/plan/trial read).
-- So we denormalize the flag onto the account: set once (BYPASSRLS) on
-- the first successful top-up, read for free in the existing gate row.
--
-- Default false so every existing row keeps today's behavior; the
-- backfill flips any account that already has a completed top-up so the
-- carve-out is correct for existing purchasers with no code path needed.
-- Idempotent: ADD COLUMN IF NOT EXISTS (replay-safe).

ALTER TABLE credit_accounts
  ADD COLUMN IF NOT EXISTS has_purchased boolean NOT NULL DEFAULT false;

--> statement-breakpoint

-- Backfill existing purchasers from the append-only ledger (a completed
-- top-up = a real purchase). Runs as the migrator (BYPASSRLS), so RLS on
-- credit_ledger does not hide rows here.
UPDATE credit_accounts ca
SET has_purchased = true
WHERE EXISTS (
  SELECT 1 FROM credit_ledger cl
  WHERE cl.account_id = ca.id AND cl.kind = 'topup'
);
