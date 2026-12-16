-- Migration 0147: the deck a file was made from (Open as PPTX, 24 Nov 2026).
--
-- A simpleslides deck's Open as PPTX (routes/documents/simpleslides.ts POST /documents/:id/simpleslides/pptx-file)
-- converts the deck into a new .pptx document in the same workspace and opens it in the editor. The new row names the
-- deck it came from: the editor shows "Made from <deck>", and a second Open as PPTX finds the file made before and
-- offers it instead of making another without asking. The conversion is one way: the deck is never changed by it.
--
-- Nullable, no default, no backfill: every file made before has none. ON DELETE SET NULL: a deck deleted for good
-- leaves its PPTX standing, without the line. Adding a nullable column without a default takes no table rewrite; the
-- index is small (only made files carry a value). Re-runnable.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS made_from_document_id uuid REFERENCES documents(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS documents_made_from_idx ON documents (made_from_document_id) WHERE made_from_document_id IS NOT NULL;
