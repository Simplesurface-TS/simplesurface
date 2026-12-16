-- Migration 0148: a workspace's default look for new decks (Looks, S4, 25 Nov 2026).
--
-- A look is a Bench record (`slides:look/<id>`); a new deck is drawn in the look its card shows at Start. When the
-- analyst picks none on the card and Moe suggests none, the workspace's default look is used, else the deck type's
-- look, else classic (lib/file-jobs.ts startLook). Set by an owner or editor (PATCH /workspaces/:id `defaultLook`),
-- checked against the looks offered then; a look removed later draws classic.
--
-- Nullable, no default, no backfill: every workspace made before has none, and nothing changes for it. Adding a
-- nullable column without a default takes no table rewrite (safe while the old release still runs). Re-runnable.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS default_look text;
