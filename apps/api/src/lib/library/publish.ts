/**
 * Publishing a Library publication (routes/admin/library.ts): a deliberate act by a platform admin, never a side effect
 * of sharing. Each item is a frozen snapshot of one of the admin's own documents, made by the copy flow itself
 * (lib/document-shares/copy-document.ts) into a workspace of the admin's that is archived at birth: the public page
 * reads that copy, so later edits to the source never reach it, and "Open in Simplesurface" copies it exactly as a
 * share link's copy would. Republishing takes new snapshots as a new edition under the same slug.
 *
 * Order: every snapshot first (no publication row is touched), then ONE transaction writes the items and moves the
 * publication to the new edition. A failed snapshot leaves the publication as it was (an archived workspace may be left
 * behind, which is harmless and visible to the admin).
 */
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import {
  documents,
  publicationItems,
  publications,
  workspaceMembers,
  type PublicationItemRole,
} from "../../db/schema.js";
import { copyDocumentToNewWorkspace } from "../document-shares/copy-document.js";
import { loadSharedDeck } from "../document-shares/shared-doc.js";
import { readDeckKit } from "../../simpleslides/store.js";
import { getFile } from "../file-store.js";
import { deckReader, workbookReader, type ItemReader } from "./reader.js";

/** The document format each role takes. */
export const ROLE_FORMAT: Record<PublicationItemRole, string> = {
  deck: "simpleslides",
  workbook: "xlsx",
  report: "simpledoc",
};

type PublishItemInput = { documentId: string; role: PublicationItemRole };

type PublishError =
  | { error: "document_not_found"; documentId: string }
  | { error: "wrong_format"; documentId: string; role: PublicationItemRole }
  | { error: "snapshot_failed"; documentId: string };

type Snapshot = {
  role: PublicationItemRole;
  title: string;
  format: string;
  sourceDocumentId: string;
  sourceVersion: number;
  sourceStoragePath: string | null;
  snapshotWorkspaceId: string;
  snapshotDocumentId: string;
  reader: ItemReader;
};

/**
 * A document the admin may publish: in a workspace they are a member of, not in the Bin. Null otherwise (the same
 * answer for "doesn't exist" and "not yours").
 */
async function ownDocument(fastify: FastifyInstance, adminId: string, documentId: string) {
  const [row] = await fastify.adminDb
    .select({
      id: documents.id,
      workspaceId: documents.workspaceId,
      title: documents.title,
      format: documents.format,
      version: documents.version,
      storagePath: documents.storagePath,
    })
    .from(documents)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, documents.workspaceId),
        eq(workspaceMembers.userId, adminId)
      )
    )
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** What the public page shows of a snapshot that is worked out once (lib/library/reader.ts). Never fails a publish. */
async function readerFor(
  fastify: FastifyInstance,
  snap: { workspaceId: string; documentId: string },
  format: string,
  log: FastifyBaseLogger
): Promise<ItemReader> {
  try {
    if (format === "simpleslides") {
      const shared = await loadSharedDeck(fastify, snap);
      if (!shared) return { kind: "none" };
      const kit = await readDeckKit(snap.workspaceId, snap.documentId, shared.deck).catch(
        () => null
      );
      return deckReader(shared.deck, kit);
    }
    if (format === "xlsx") {
      const [doc] = await fastify.adminDb
        .select({ storagePath: documents.storagePath })
        .from(documents)
        .where(eq(documents.id, snap.documentId))
        .limit(1);
      const bytes = doc?.storagePath ? await getFile(doc.storagePath) : null;
      return bytes ? workbookReader(bytes) : { kind: "none" };
    }
  } catch (err) {
    log.warn({ err, documentId: snap.documentId }, "library_reader_failed");
  }
  return { kind: "none" };
}

/** Snapshots every item, in order; the first item that can't be published stops it (nothing is written). */
export async function snapshotItems(
  fastify: FastifyInstance,
  args: {
    adminId: string;
    adminOrgId: string;
    publicationTitle: string;
    items: PublishItemInput[];
    log: FastifyBaseLogger;
  }
): Promise<{ ok: true; snapshots: Snapshot[] } | ({ ok: false } & PublishError)> {
  const sources = [];
  for (const item of args.items) {
    const doc = await ownDocument(fastify, args.adminId, item.documentId);
    if (!doc) return { ok: false, error: "document_not_found", documentId: item.documentId };
    if (doc.format !== ROLE_FORMAT[item.role])
      return { ok: false, error: "wrong_format", documentId: item.documentId, role: item.role };
    sources.push({ item, doc });
  }
  const snapshots: Snapshot[] = [];
  for (const { item, doc } of sources) {
    const made = await copyDocumentToNewWorkspace(fastify, {
      source: { workspaceId: doc.workspaceId, documentId: doc.id },
      callerId: args.adminId,
      callerOrgId: args.adminOrgId,
      origin: null,
      workspaceName: `Library · ${args.publicationTitle}`.slice(0, 255),
      workspaceStatus: "archived",
      log: args.log,
      logFields: { libraryDocumentId: doc.id },
    });
    if (made.status !== "created")
      return { ok: false, error: "snapshot_failed", documentId: doc.id };
    const snap = { workspaceId: made.workspaceId, documentId: made.documentId };
    snapshots.push({
      role: item.role,
      title: doc.title,
      format: doc.format,
      sourceDocumentId: doc.id,
      sourceVersion: doc.version,
      sourceStoragePath: doc.storagePath,
      snapshotWorkspaceId: snap.workspaceId,
      snapshotDocumentId: snap.documentId,
      reader: await readerFor(fastify, snap, doc.format, args.log),
    });
  }
  return { ok: true, snapshots };
}

type PublicationFields = {
  title: string;
  finding: string;
  summary: string;
  topic: string;
  featured?: boolean;
};

/** A new publication at edition 1, with its items, in one transaction. */
export async function insertPublication(
  fastify: FastifyInstance,
  args: { slug: string; fields: PublicationFields; adminId: string; snapshots: Snapshot[] }
): Promise<{ id: string }> {
  return fastify.adminDb.transaction(async (tx) => {
    if (args.fields.featured) await tx.update(publications).set({ featured: false });
    const [pub] = await tx
      .insert(publications)
      .values({
        slug: args.slug,
        title: args.fields.title,
        finding: args.fields.finding,
        summary: args.fields.summary,
        topic: args.fields.topic,
        featured: args.fields.featured ?? false,
        edition: 1,
        status: "published",
        createdBy: args.adminId,
      })
      .returning({ id: publications.id });
    await tx.insert(publicationItems).values(
      args.snapshots.map((s, position) => ({
        ...s,
        publicationId: pub!.id,
        edition: 1,
        position,
      }))
    );
    return { id: pub!.id };
  });
}

/** A new edition of an existing publication (same slug): its items, and the publication moved to it and published. */
export async function insertEdition(
  fastify: FastifyInstance,
  args: { publicationId: string; fields: Partial<PublicationFields>; snapshots: Snapshot[] }
): Promise<{ edition: number } | null> {
  return fastify.adminDb.transaction(async (tx) => {
    const [pub] = await tx
      .select({ edition: publications.edition })
      .from(publications)
      .where(eq(publications.id, args.publicationId))
      .for("update")
      .limit(1);
    if (!pub) return null;
    const edition = pub.edition + 1;
    if (args.fields.featured) await tx.update(publications).set({ featured: false });
    await tx
      .update(publications)
      .set({
        ...args.fields,
        edition,
        status: "published",
        publishedAt: new Date(),
        unpublishedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(publications.id, args.publicationId));
    await tx.insert(publicationItems).values(
      args.snapshots.map((s, position) => ({
        ...s,
        publicationId: args.publicationId,
        edition,
        position,
      }))
    );
    return { edition };
  });
}
