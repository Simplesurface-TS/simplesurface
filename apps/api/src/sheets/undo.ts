/**
 * Undo of Moe's change to a simplesheet (the Undo on the line under the answer, POST /moe/file/:id/undo): the copy
 * from before the change is saved as the next version (reason "undo"), through the one file lifecycle
 * (lib/collab/file-save.ts). Refused, with the simpledoc's own words (copy:filing.UNDO_CHANGED), when the file changed
 * since: a save in the editor or another change of Moe's moved it past the version Moe's change made. Refused too when
 * someone else holds the check-out. Keep is doing nothing, as on a simpledoc.
 */
import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { documents } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import { getFile } from "../lib/file-store.js";
import { saveFileVersion, StaleFile } from "../lib/collab/file-save.js";
import { writeAccess } from "../lib/collab/leases.js";
import { defineText } from "../moe-content/store.js";

/** What the Undo saves as its version's note (copy:simplesheet.UNDONE). */
const undoneNote = defineText("copy:simplesheet.UNDONE", "Moe's change undone.");

/** A simplesheet change's undo record, on its filing (filing/engine.ts FilingInternals.sheet). */
export type SheetUndo = {
  before: { storagePath: string; sizeBytes: number };
  after: { version: number; storagePath: string };
};

export async function undoSheetChange(
  fastify: FastifyInstance,
  ctx: { userId: string; orgId: string | null },
  documentId: string,
  undo: SheetUndo
): Promise<{ ok: true } | { ok: false; status: number; changed?: true; error?: string }> {
  const doc = await withRLS(fastify.db, ctx, async (tx) => {
    const [d] = await tx
      .select({
        id: documents.id,
        workspaceId: documents.workspaceId,
        version: documents.version,
        storagePath: documents.storagePath,
        sizeBytes: documents.sizeBytes,
        uploadedBy: documents.uploadedBy,
      })
      .from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .limit(1);
    return d ?? null;
  });
  if (!doc) return { ok: false, status: 404, error: "document_not_found" };
  // Changed since Moe's change: the analyst's or another change sits on top of it, so it is not taken back.
  if (doc.version !== undo.after.version || doc.storagePath !== undo.after.storagePath)
    return { ok: false, status: 409, changed: true };
  const w = await writeAccess(fastify, {
    itemId: doc.id,
    workspaceId: doc.workspaceId,
    userId: ctx.userId,
  });
  if (!w.ok) return { ok: false, status: 409, error: "checked_out" };
  const bytes = undo.before.storagePath ? await getFile(undo.before.storagePath) : null;
  if (!bytes) return { ok: false, status: 404, error: "no_version" };
  try {
    await saveFileVersion(fastify, {
      documentId: doc.id,
      workspaceId: doc.workspaceId,
      expect: doc.version,
      before: doc,
      bytes,
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ext: "xlsx",
      reason: "undo",
      note: undoneNote(),
      userId: ctx.userId,
      replaced: true,
    });
  } catch (e) {
    if (e instanceof StaleFile) return { ok: false, status: 409, changed: true };
    throw e;
  }
  return { ok: true };
}
