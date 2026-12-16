-- Migration 0123: the credit enforcement switch defaults to 'enforce'
-- (launch blocker 4, 21 Oct 2026 audit).
--
-- billing_settings.enforcement_mode (key 'default') is the ONE switch
-- that stops a run at $0; 'warn' lets a balance run negative. 0080
-- created the column with DEFAULT 'warn' and seeded the row with it.
--
-- 1. New column default: 'enforce'.
-- 2. The seeded 'default' row is PINNED to 'enforce' on every database,
--    new and existing alike, live and staging included (CTPO decision on
--    review H2: the audit's intent for blocker 4 is that the launch deploy
--    itself makes runs stop at $0, not a console step someone can skip).
--    The API also logs at startup and flags on /admin/devops if the row
--    ever reads anything else (lib/credits/enforcement-check.ts).
--
-- Idempotent: SET DEFAULT is repeatable; the UPDATE matches nothing once
-- the row reads 'enforce'.

ALTER TABLE billing_settings ALTER COLUMN enforcement_mode SET DEFAULT 'enforce';

--> statement-breakpoint

UPDATE billing_settings
SET enforcement_mode = 'enforce', updated_at = now()
WHERE key = 'default'
  AND enforcement_mode <> 'enforce';
