/**
 * The Library funnel's export step (migration 0152): one `copy_exported` publication_events row each time a reader
 * downloads their Library copy, or a file made from it (Open as PPTX's .pptx: documents.made_from_document_id, in the
 * copy's workspace, and any file made from that in turn).
 *
 * The publication is found through the downloaded document's workspace: `workspaces.created_from_publication_item_id`
 * (set only on a Library copy's own workspace, lib/document-shares/copy-document.ts) names the item, and the item its
 * publication. The row carries the copy's workspace and copied document, as its `copy_created` row does, so the funnel
 * (lib/library/funnel.ts) attributes it the same way. A document in any other workspace, or a file in the copy's
 * workspace that was not made from the copy (an upload), writes nothing.
 *
 * The route hooks call `noteCopyExported` next to `noteUserFirst(..., "export")`: it never waits on or fails the
 * download it rides on. A missed row is a reporting gap, never a broken download.
 */
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";

/** postgres-js answers an array; another driver `{ rows }`. */
const rowsOf = <T>(r: T[] | { rows: T[] }): T[] => (Array.isArray(r) ? r : r.rows);

/** Write the row when `documentId` is a Library copy or a file made from one. True when a row was written. */
export async function recordCopyExported(
  fastify: Pick<FastifyInstance, "adminDb">,
  userId: string,
  documentId: string
): Promise<boolean> {
  const rows = await fastify.adminDb.execute<{ id: string }>(sql`
    WITH RECURSIVE copy AS (
      SELECT d.workspace_id, i.publication_id, i.id AS item_id, i.edition,
             coalesce(
               (SELECT e.copy_document_id FROM publication_events e
                 WHERE e.type = 'copy_created' AND e.copy_workspace_id = d.workspace_id
                   AND e.publication_id = i.publication_id AND e.copy_document_id IS NOT NULL
                 ORDER BY e.created_at LIMIT 1),
               (SELECT f.id FROM documents f
                 WHERE f.workspace_id = d.workspace_id AND f.made_from_document_id IS NULL
                 ORDER BY f.created_at, f.id LIMIT 1)
             ) AS copy_document_id
        FROM documents d
        JOIN workspaces w ON w.id = d.workspace_id
        JOIN publication_items i ON i.id = w.created_from_publication_item_id
       WHERE d.id = ${documentId}::uuid
    ), made (id) AS (
        SELECT copy_document_id FROM copy
      UNION
        SELECT d.id FROM documents d JOIN made ON d.made_from_document_id = made.id
         WHERE d.workspace_id = (SELECT workspace_id FROM copy)
    )
    INSERT INTO publication_events (publication_id, item_id, edition, type, user_id, copy_workspace_id,
                                    copy_document_id)
    SELECT publication_id, item_id, edition, 'copy_exported', ${userId}::uuid, workspace_id, copy_document_id
      FROM copy
     WHERE copy_document_id IS NOT NULL
       AND ${documentId}::uuid IN (SELECT id FROM made)
    RETURNING id`);
  return rowsOf(rows).length > 0;
}

/** Fire-and-forget `recordCopyExported` for the download routes: never awaited by the request, errors only logged. */
export function noteCopyExported(
  fastify: Pick<FastifyInstance, "adminDb">,
  log: FastifyBaseLogger,
  userId: string | null | undefined,
  documentId: string
): void {
  if (!userId) return;
  recordCopyExported(fastify, userId, documentId).catch((err: unknown) =>
    log.warn({ err, userId, documentId }, "library_export_event_failed")
  );
}
