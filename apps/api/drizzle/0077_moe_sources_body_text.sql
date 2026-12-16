-- Phase 1b (trust substrate) — persist the fuller fetched source body.
-- moe_sources previously kept only a 400-char `excerpt`; the grounded/inferred
-- labeling (Phase 1c) needs real content to judge a cited claim against.
-- Nullable + no backfill: additive, metadata-only (no table rewrite on
-- Postgres for a nullable column with no default), so it's safe to ship
-- ahead of any consumer. Pre-1b rows stay null; the judge treats a
-- null/empty body conservatively (→ inferred, never a false pass).
ALTER TABLE "moe_sources" ADD COLUMN "body_text" text;
