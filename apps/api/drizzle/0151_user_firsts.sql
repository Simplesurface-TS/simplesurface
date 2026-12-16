-- Migration 0150: per-account firsts for the GTM cohort export (26 Nov 2026).
--
-- first_edit_at   when the person first saved a change of their own to a document (a simpledoc, deck or file save).
-- first_export_at when the person first downloaded a PPTX, DOCX, XLSX or PDF.
-- came_from       'share' | 'library' | 'direct': where the sign-up came from, set once after sign-up.
-- email_verified  Clerk's verification status of the primary email; NULL = not read yet.
-- Each first is set once (UPDATE ... WHERE col IS NULL, lib/user-firsts.ts) and never overwritten. Read by
-- GET /admin/users/cohort.csv and the Today page's usage counts.
--
-- Additive and idempotent: nullable columns, no default, no backfill (existing accounts read as NULL). lock_timeout
-- as in 0145, so a busy users table makes this give up and retry rather than queue sign-ins.

SET LOCAL lock_timeout = '5s';

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS first_edit_at TIMESTAMPTZ;

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS first_export_at TIMESTAMPTZ;

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS came_from TEXT;

--> statement-breakpoint

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN;

--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
