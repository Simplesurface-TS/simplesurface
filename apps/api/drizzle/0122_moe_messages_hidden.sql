-- Migration 0122: rewind a Moe chat. A message is hidden, never deleted.
--
-- moe_messages.hidden_at: when a rewind took the message out of the chat. A hidden message is not shown, not read
--   into Moe's next turn and not copied into a branch; the admin and bench views still show it. Rows are never
--   deleted and sequence numbers are never reused, because every watermark in the chat is a sequence number.
-- moe_messages.hidden_by_rewind: the rewind that hid it (one id per rewind), so "Undo rewind" brings back exactly the
--   messages that one rewind hid.
--
-- Additive and nullable: no backfill, no RLS change (the column inherits the moe_messages policy). The partial index
-- serves the chat's own reads, which now skip hidden rows. Idempotency: IF NOT EXISTS.

ALTER TABLE moe_messages ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;

--> statement-breakpoint

ALTER TABLE moe_messages ADD COLUMN IF NOT EXISTS hidden_by_rewind UUID;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_messages_run_visible_idx ON moe_messages (run_id, sequence_num) WHERE hidden_at IS NULL;
