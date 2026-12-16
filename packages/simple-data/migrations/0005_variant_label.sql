-- unit and variant_label are computed at sync time from `name` (brief §2.1) —
-- the WB `unit` field is empty on virtually every indicator, and the
-- differentiator between sibling unit-variants needs the whole family in
-- hand, which only syncCatalog has. This migration only adds the column;
-- re-running `pnpm sync:catalog` backfills real values for every existing
-- row (syncCatalog upserts unconditionally and is idempotent).
ALTER TABLE indicators ADD COLUMN variant_label text NOT NULL DEFAULT '';
