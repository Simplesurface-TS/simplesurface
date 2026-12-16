-- Migration 0135: an offer can be `replaced` (C4b, one card per ask).
--
-- When Moe offers a new, different card in a chat, every earlier open card of that chat becomes `replaced`
-- (lib/file-jobs.ts placeOffer): it starts nothing and shows as an older card does. The status column is text; only
-- the check constraint from 0117 names the allowed values, so it is widened by one value. Nothing else changes.
--
-- Online: the new constraint is added NOT VALID (no scan under the ACCESS EXCLUSIVE lock), then validated (a scan
-- under SHARE UPDATE EXCLUSIVE, which does not block reads or writes). Every existing row already satisfies it.
-- Re-runnable: DROP CONSTRAINT IF EXISTS before ADD.
ALTER TABLE file_jobs DROP CONSTRAINT IF EXISTS file_jobs_status_chk;
--> statement-breakpoint
ALTER TABLE file_jobs ADD CONSTRAINT file_jobs_status_chk CHECK (
  (kind = 'offer' AND status IN ('open', 'started', 'declined', 'replaced'))
  OR (kind = 'job' AND status IN ('running', 'done', 'failed', 'stopped'))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE file_jobs VALIDATE CONSTRAINT file_jobs_status_chk;
