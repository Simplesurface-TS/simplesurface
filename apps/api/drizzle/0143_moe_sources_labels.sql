-- Migration 0143: a web source's clean title and publisher, captured once when it is stored (F2, 18 Nov 2026). Until
-- now each reader cleaned a page title at display time (the HTML deck's source line, simpleslides/assemble.ts); the
-- shared cleaning (packages/shared/src/source-label.ts) now runs where moe_sources rows are written
-- (db/moe-sources.ts upsertMoeSources), and readers can take the stored values.
--
-- `title` is never changed: it stays the title as the search provider gave it. Both new columns are nullable: a row
-- from before carries null, and a reader falls back to its own cleaning of `title`.
--
-- Additive and online: two nullable columns, no default, no rewrite. Re-runnable: IF NOT EXISTS.

ALTER TABLE moe_sources ADD COLUMN IF NOT EXISTS clean_title text;
--> statement-breakpoint
ALTER TABLE moe_sources ADD COLUMN IF NOT EXISTS publisher text;
