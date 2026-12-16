-- Migration 0020: strip retired `type: "file"` blocks out of
-- existing canvas_states.blocks JSONB rows.
--
-- Sprint 12.6 (D2.9). FileBlockNode was retired in 12.6; the
-- canvas validation Zod schema no longer accepts `type: "file"`
-- blocks, and the React Flow node-type registry doesn't render
-- them. Without this cleanup, every workspace whose canvas was
-- saved pre-12.6 with a file-block on it would hit the canvas
-- validation 400 on its next load (or render a phantom no-op
-- node, depending on which path executes first).
--
-- The fix is a one-shot UPDATE that filters file-kind entries
-- out of every blocks array. JSONB SET takes a path; here we
-- replace `blocks` with the result of:
--
--   (
--     SELECT jsonb_agg(b)
--     FROM jsonb_array_elements(blocks) b
--     WHERE b->>'type' <> 'file'
--   )
--
-- coalesced to '[]' so a workspace whose canvas was JUST file
-- blocks doesn't end up with NULL.
--
-- Destructive change. Rollback would require restoring from a
-- pg_dump taken pre-migration (which Cloud SQL backs up daily,
-- so the worst case is rolling back the database to the prior
-- automated backup — discussed in the hand-back's risks section).
-- For a beta-stage workspace, the user-visible impact is limited
-- to "any file blocks I had on the canvas no longer appear" —
-- the underlying documents row (which migration 0017 backed
-- every file with) remains in the sidebar.

UPDATE canvas_states
   SET blocks = COALESCE(
         (SELECT jsonb_agg(b)
            FROM jsonb_array_elements(blocks) b
           WHERE b->>'type' <> 'file'),
         '[]'::jsonb
       ),
       updated_at = NOW()
 WHERE EXISTS (
   SELECT 1
     FROM jsonb_array_elements(blocks) b
    WHERE b->>'type' = 'file'
 );
