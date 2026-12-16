-- Migration 0046: drop the in-app marketing content engine.
--
-- The marketing_content + marketing_images tables (migration 0045)
-- backed an in-app blog/docs/legal/pricing engine + Content Studio.
-- That whole public-facing marketing surface has moved to an external
-- site (Wix), so the tables, their RLS policies, and indexes are
-- removed. The application code (routes, Content Studio, seed) is
-- removed in the same change.
--
-- Forward-only: 0045 stays in history (it was applied to staging);
-- this migration reverses it. DROP TABLE cascades the table's RLS
-- policies and indexes, so no separate policy/index drops are needed.

DROP TABLE IF EXISTS marketing_content;

--> statement-breakpoint

DROP TABLE IF EXISTS marketing_images;
