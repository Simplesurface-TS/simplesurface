/**
 * A document read for a public reader, by its workspace and id alone: what a share link shows (routes/public/shares.ts)
 * and what a published Library item shows (routes/public/library.ts, whose items are frozen copies). The caller has
 * already decided the document may be shown (a live share, a published item); these read it on adminDb (no session),
 * and only when it still exists, is not in the Bin, and is of the format asked for.
 *
 * Moved here unchanged from routes/public/shares.ts (Library pilot): a share row is a `DocRef` as it stands.
 */
import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import type { SimpleDeck } from "@simplesurface/shared";
import { documents, images, simpleDocs } from "../../db/schema.js";
import { readShownDeck } from "../../simpleslides/store.js";
import { imageIdsInDoc } from "./simpledoc-share.js";

/** Which document: its workspace (a deck's pictures are stored by workspace and document) and its id. */
export type DocRef = { workspaceId: string; documentId: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The document's row: it must still exist (not in the Bin) and be of `format`. */
async function loadSharedDocRow(
  fastify: FastifyInstance,
  ref: DocRef,
  format: "simpledoc" | "simpleslides"
): Promise<{ title: string; storagePath: string | null } | null> {
  const [doc] = await fastify.adminDb
    .select({
      title: documents.title,
      format: documents.format,
      storagePath: documents.storagePath,
    })
    .from(documents)
    .where(and(eq(documents.id, ref.documentId), isNull(documents.deletedAt)))
    .limit(1);
  return doc && doc.format === format ? { title: doc.title, storagePath: doc.storagePath } : null;
}

/** A simpledoc's content (loadSharedDocRow). */
export async function loadSharedSimpleDoc(
  fastify: FastifyInstance,
  ref: DocRef
): Promise<{ title: string; json: unknown } | null> {
  const doc = await loadSharedDocRow(fastify, ref, "simpledoc");
  if (!doc) return null;
  const [body] = await fastify.adminDb
    .select({ contentJson: simpleDocs.contentJson })
    .from(simpleDocs)
    .where(eq(simpleDocs.documentId, ref.documentId))
    .limit(1);
  if (!body) return null;
  return { title: doc.title, json: body.contentJson };
}

/** A deck's row (loadSharedDocRow), with where its deck is stored now. */
export async function loadSharedDeckRow(
  fastify: FastifyInstance,
  ref: DocRef
): Promise<{ title: string; storagePath: string } | null> {
  const doc = await loadSharedDocRow(fastify, ref, "simpleslides");
  return doc?.storagePath ? { title: doc.title, storagePath: doc.storagePath } : null;
}

/** The deck as stored now, and where it was read (one moment: the kit goes with it). */
export async function loadSharedDeck(
  fastify: FastifyInstance,
  ref: DocRef
): Promise<{ title: string; storagePath: string; deck: SimpleDeck } | null> {
  const doc = await loadSharedDeckRow(fastify, ref);
  if (!doc) return null;
  // As a reader is shown it: its charts drawn as code draws them now (store.ts readShownDeck).
  const deck = await readShownDeck(doc.storagePath, ref.workspaceId, ref.documentId);
  return deck ? { title: doc.title, storagePath: doc.storagePath, deck } : null;
}

type ShareImageRow = Pick<
  typeof images.$inferSelect,
  "gcsPath" | "mimeType" | "sizeBytes" | "widthPx" | "heightPx"
>;

/**
 * One picture of a simpledoc: only when the document shows it AND it belongs to the document's workspace. Any other
 * id — another document's picture, another workspace's — is not found.
 */
export async function loadShareImageRow(
  fastify: FastifyInstance,
  ref: DocRef,
  docJson: unknown,
  imageId: string
): Promise<ShareImageRow | null> {
  const id = imageId.toLowerCase();
  if (!UUID_RE.test(id) || !imageIdsInDoc(docJson).has(id)) return null;
  const [row] = await fastify.adminDb
    .select({
      gcsPath: images.gcsPath,
      mimeType: images.mimeType,
      sizeBytes: images.sizeBytes,
      widthPx: images.widthPx,
      heightPx: images.heightPx,
    })
    .from(images)
    .where(and(eq(images.id, id), eq(images.workspaceId, ref.workspaceId)))
    .limit(1);
  return row ?? null;
}
