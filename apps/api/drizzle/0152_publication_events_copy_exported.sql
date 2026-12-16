-- Migration 0152: the Library funnel's export step (27 Nov 2026).
--
-- A reader who downloads their Library copy, or a file made from it (Open as PPTX's .pptx, any file made from that in
-- turn), is recorded as one publication_events row of type 'copy_exported' (lib/library/export-event.ts). The funnel
-- (lib/library/funnel.ts) then counts "edited or exported within 7 days" and shows exports as their own step.
--
-- Widens the publication_events.type CHECK (migration 0150) with that one value, nothing else. Additive and online as
-- in 0140: the new constraint is added NOT VALID (no scan under the lock) and validated after, so writes wait only for
-- the swap. Re-runnable: DROP ... IF EXISTS before the ADD. No backfill.

ALTER TABLE publication_events DROP CONSTRAINT IF EXISTS publication_events_type_check;

--> statement-breakpoint

ALTER TABLE publication_events
  ADD CONSTRAINT publication_events_type_check
    CHECK (type IN ('view', 'slide_moved', 'source_opened', 'open_clicked', 'copy_created', 'signup_completed',
                    'copy_exported')) NOT VALID;

--> statement-breakpoint

ALTER TABLE publication_events VALIDATE CONSTRAINT publication_events_type_check;
