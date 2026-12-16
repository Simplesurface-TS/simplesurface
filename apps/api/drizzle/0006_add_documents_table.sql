-- Migration 0006: Multi-document per workspace.
--
-- The sprint-scope decision was: each workspace can hold many docs,
-- but the UI only renders one at a time. Before this migration the
-- `document_states` table had workspace_id as its PRIMARY KEY, which
-- hard-capped a workspace to one doc.
--
-- This migration:
--   1. Creates a new `documents` table keyed on its own UUID id.
--   2. Backfills existing `document_states` rows so every workspace
--      keeps its current document as the first doc (position = 0).
--   3. Keeps `document_states` in place (unused by new code) for one
--      release as a read-only backstop; a later migration can drop
--      it once we're confident no code paths touch it.
--   4. Enables RLS on the new table using the same pattern as
--      canvas_states / document_states / files (see 0005).

CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"title" varchar(500) DEFAULT 'Untitled' NOT NULL,
	"content" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "documents_workspace_id_idx" ON "documents" ("workspace_id");
--> statement-breakpoint
CREATE INDEX "documents_workspace_position_idx" ON "documents" ("workspace_id","position");
--> statement-breakpoint

-- Backfill: copy each existing document_states row into documents as
-- the first (and, for now, only) doc for that workspace. Preserve
-- title, content, version, and updated_at metadata so analysts don't
-- see the doc "reset" after deploy.
INSERT INTO "documents" ("workspace_id", "title", "content", "position", "version", "updated_at", "updated_by")
SELECT "workspace_id", "title", "content", 0, "version", "updated_at", "updated_by"
FROM "document_states";
--> statement-breakpoint

-- RLS: same isolation pattern as canvas_states / document_states /
-- files. User can only read/write documents in workspaces where they
-- have a membership row.
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "documents_isolation" ON "documents"
	USING (
		"workspace_id" IN (
			SELECT wm.workspace_id FROM workspace_members wm
			WHERE wm.user_id = app_current_user_id()
		)
	)
	WITH CHECK (
		"workspace_id" IN (
			SELECT wm.workspace_id FROM workspace_members wm
			WHERE wm.user_id = app_current_user_id()
		)
	);
