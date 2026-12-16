-- Phase 2 (deep-read honesty) — persist the deep_read read_status so the
-- grounded/inferred labeling can deterministically downgrade a claim cited
-- to a degraded/failed source, and so that label survives a reload. Only
-- deep_read rows carry a value; search-result rows (and all pre-Phase-2 rows)
-- stay null. Nullable + no backfill: additive, metadata-only (no table rewrite
-- on Postgres for a nullable column with no default), safe to ship ahead of
-- the consumer. A null read_status is treated as "unknown / not a deep_read"
-- and never penalizes grounding on its own.
ALTER TABLE "moe_sources" ADD COLUMN "read_status" text;
