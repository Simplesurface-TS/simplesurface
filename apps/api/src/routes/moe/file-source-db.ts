// The database and file-store side of loadFiles (load-files.ts): documents rows under the user's RLS, simple.doc
// markdown, and stored bytes (GCS when deployed, the local folder in local dev).
import { and, eq, inArray, isNull } from "drizzle-orm";
import { docToMarkdown, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { documents, simpleDocs } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import type { Database } from "../../db/index.js";
import { getFile } from "../../lib/file-store.js";
import type { FileSourceDeps } from "./load-files.js";
import { moeWrote } from "../../moe-next/filing/authorship.js";

/** Rows and contents from the database (under the user's RLS) and the file store. */
export function dbFileSource(
  db: Database,
  who: { userId: string; orgId: string | null },
  workspaceId: string
): FileSourceDeps {
  return {
    findDocuments: (ids) =>
      withRLS(db, who, (tx) =>
        tx
          .select({
            id: documents.id,
            workspaceId: documents.workspaceId,
            title: documents.title,
            format: documents.format,
            mimeType: documents.mimeType,
            storagePath: documents.storagePath,
          })
          .from(documents)
          .where(
            and(
              inArray(documents.id, ids),
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt)
            )
          )
      ),
    simpleDocMarkdown: async (documentId) => {
      const [row] = await withRLS(db, who, (tx) =>
        tx
          .select({ contentJson: simpleDocs.contentJson })
          .from(simpleDocs)
          .where(eq(simpleDocs.documentId, documentId))
          .limit(1)
      );
      return row ? docToMarkdown(row.contentJson as SimpleDocJSON) : null;
    },
    simpleDocMoeText: async (documentId) => {
      const [row] = await withRLS(db, who, (tx) =>
        tx
          .select({ contentJson: simpleDocs.contentJson, hashes: simpleDocs.moeSectionHashes })
          .from(simpleDocs)
          .where(eq(simpleDocs.documentId, documentId))
          .limit(1)
      );
      return row
        ? moeWrote(row.contentJson as SimpleDocJSON, row.hashes as Record<string, string> | null)
        : [];
    },
    readBytes: async (storagePath) => {
      const buffer = await getFile(storagePath);
      return buffer ? new Uint8Array(buffer) : null;
    },
  };
}
