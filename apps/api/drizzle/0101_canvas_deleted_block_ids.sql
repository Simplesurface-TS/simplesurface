-- Issue #2 — durable delete tombstone for canvas blocks.
--
-- A block the analyst deleted came back to life when the workspace/chat was
-- reopened within RECONCILE_WINDOW_MS (~1h): reload-reconcile replays a run's
-- durable canvas spawn artifacts and deduped ONLY by "block already in the
-- store", so a deliberately-deleted block (absent from the store) was re-added.
--
-- The delete WAS persisted (canvas_states.blocks no longer held it). The gap is
-- that absence alone is ambiguous: the reconcile exists precisely to recover
-- blocks a run produced that were NEVER autosaved (no client attached), so it
-- cannot treat "absent from canvas_states" as "deleted". Intent has to be
-- recorded explicitly — hence a tombstone.
--
-- It rides the canvas_states row the client already autosaves, so no new table
-- and no new write path: additive, defaulted, NOT NULL. Existing rows get '[]'.
-- No data change and no backfill.

ALTER TABLE canvas_states
  ADD COLUMN IF NOT EXISTS deleted_block_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
