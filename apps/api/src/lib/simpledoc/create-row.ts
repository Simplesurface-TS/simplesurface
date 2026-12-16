/**
 * Insert a new simple.doc: the `documents` row + its `simple_docs` row.
 * Used by POST /workspaces/:id/documents (format simpledoc) and by Moe's
 * update planner ("new document"); re-exported from
 * routes/documents/simpledoc-sections.ts. Kept free of Hocuspocus so the
 * documents router stays light to import.
 */
import { eq } from "drizzle-orm";
import { deriveSnapshot, sectionHashes } from "@simplesurface/simpledoc";
import { documents, simpleDocs } from "../../db/schema.js";
import type { Database } from "../../db/index.js";

const SIMPLEDOC_MIME = "application/vnd.simplesurface.simpledoc+json";

/**
 * Insert a new simple.doc (`documents` row + `simple_docs` row) inside the
 * caller's RLS transaction. The caller checks access (editor on the
 * workspace). `moeSectionSids`: sections Moe wrote — their current hashes
 * go into `moe_section_hashes` so a later analyst edit is detected.
 */
export async function createSimpleDocRow(
  tx: Database,
  input: {
    workspaceId: string;
    userId: string;
    title: string;
    yjsState: Uint8Array;
    moeSectionSids?: readonly string[];
  }
): Promise<typeof documents.$inferSelect> {
  const snapshot = deriveSnapshot(input.yjsState);
  const existing = await tx
    .select({ position: documents.position })
    .from(documents)
    .where(eq(documents.workspaceId, input.workspaceId));
  const nextPosition = existing.length === 0 ? 0 : Math.max(...existing.map((e) => e.position)) + 1;

  const [inserted] = await tx
    .insert(documents)
    .values({
      workspaceId: input.workspaceId,
      title: input.title,
      format: "simpledoc",
      mimeType: SIMPLEDOC_MIME,
      sizeBytes: 0,
      storagePath: null,
      fileId: null,
      uploadedBy: input.userId,
      position: nextPosition,
      version: 1,
      updatedBy: input.userId,
    })
    .returning();

  let moeSectionHashes: Record<string, string> = {};
  if (input.moeSectionSids?.length) {
    const wanted = new Set(input.moeSectionSids);
    moeSectionHashes = Object.fromEntries(
      Object.entries(sectionHashes(snapshot.json)).filter(([sid]) => wanted.has(sid))
    );
  }

  await tx.insert(simpleDocs).values({
    documentId: inserted!.id,
    yjsState: Buffer.from(input.yjsState),
    contentJson: snapshot.json,
    contentText: snapshot.text,
    wordCount: snapshot.wordCount,
    version: 1,
    updatedBy: input.userId,
    moeSectionHashes,
  });
  return inserted!;
}
