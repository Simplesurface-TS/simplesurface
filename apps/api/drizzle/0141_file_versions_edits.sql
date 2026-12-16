-- Migration 0141: simpleslides editing, phase 0. A deck's versions are file_versions rows (K7, migration 0134), and a
-- deck is now changed by more than the Office editor's save: code-only changes to its slides (move, delete, duplicate),
-- a restore of an earlier version, and (next) Moe's changes and their undo. Each writes a version with its reason.
--
-- 1. file_versions.reason gains 'edit', 'restore', 'moe' and 'undo' (the CHECK from 0134 is widened).
-- 2. file_versions.note: the analyst's words on a check-in (up to 200 characters, as a simpledoc's), or code's line for
--    a change. Null on every row written before, and on any row that has none.
--
-- Additive and online: one nullable column with no default (no rewrite), and the widened CHECK added NOT VALID then
-- validated, so writes wait only for the swap. Re-runnable: IF NOT EXISTS, DROP ... IF EXISTS before each ADD.

ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS note text;

--> statement-breakpoint

ALTER TABLE file_versions DROP CONSTRAINT IF EXISTS file_versions_reason_chk;

--> statement-breakpoint

ALTER TABLE file_versions
  ADD CONSTRAINT file_versions_reason_chk
    CHECK (reason IN ('save', 'checkin', 'released', 'expired', 'edit', 'restore', 'moe', 'undo')) NOT VALID;

--> statement-breakpoint

ALTER TABLE file_versions VALIDATE CONSTRAINT file_versions_reason_chk;

--> statement-breakpoint

ALTER TABLE file_versions DROP CONSTRAINT IF EXISTS file_versions_note_len_chk;

--> statement-breakpoint

ALTER TABLE file_versions
  ADD CONSTRAINT file_versions_note_len_chk CHECK (note IS NULL OR char_length(note) <= 200);
