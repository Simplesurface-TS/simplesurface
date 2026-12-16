-- Migration 0145: where a sign-up came from (23 Nov 2026).
--
-- signup_attribution = the campaign tags (utm_source, utm_medium,
-- utm_campaign, utm_content), the referring site's host and the landing
-- path of the person's first page, sent once by the browser after sign-up
-- (POST /user/attribution, apps/api/src/routes/user-account/attribution.ts).
-- NULL for every existing user and for any sign-up that sent nothing.
-- Cleared when the account is erased (lib/erase-user.ts).
--
-- Additive and idempotent: safe to re-run.
--
-- Adding a nullable column with no default is instant, but it still takes an
-- ACCESS EXCLUSIVE lock on users. lock_timeout makes it give up after 5s
-- (instead of queueing every sign-in behind a long transaction), so a failed
-- run can simply be retried. SET LOCAL ends with the migration transaction;
-- the reset restores the default for any migration after this one in the
-- same run.

SET LOCAL lock_timeout = '5s';

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_attribution JSONB;

--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
