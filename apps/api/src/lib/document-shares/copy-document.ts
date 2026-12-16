/**
 * Copy ONE document into a brand-new, otherwise-empty workspace of the caller's: the body of a share link's "Open in
 * Simplesurface" (routes/public/shares.ts POST /public/shares/:token/copy), moved here unchanged so a published Library
 * item copies the same way (routes/public/library.ts), and so publishing itself takes its frozen snapshot the same way
 * (routes/admin/library.ts).
 *
 * Deliberately NOT `lib/workspace-template-clone.ts`'s `cloneWorkspaceFromSource`: that clones canvas state, every Moe
 * run/message/citation/source, and EVERY document in the source workspace. Someone who opens one document must not
 * walk away with the owner's other files and research history (sprinter brief §4.1). Nothing here reads or writes any
 * table `cloneWorkspaceFromSource` touches.
 *
 * Two of the route's three phases (the first, resolving what may be copied and the caller's existing copy, stays with
 * each caller):
 *   2. No transaction — read the document and copy its bytes (an external call, kept out of the transaction).
 *      A simpledoc: its content without filing marks, its own pictures, fresh Yjs state (none of the owner's edit
 *      history). A deck: as stored now, without Moe's changes waiting for Keep or Undo (deckForCopy), its kit cut down
 *      to what its pages cite (simpleslides/share-kit.ts), its pictures. Anything else: its stored object.
 *   3. Short transaction, RLS-scoped to the CALLER: create their workspace, one document, the attribution column.
 *      Never grants membership on the source workspace; never writes to any row the owner owns.
 *
 * The race (two tabs, a retry): the caller's check-then-act for an existing copy can pass twice. The partial unique
 * index on the attribution column (0106 for shares, 0150 for Library items) makes the loser's insert fail; the loser
 * deletes what phase 2 stored for it (an orphan there is a storage leak) and answers `race_lost`, so the caller re-reads
 * the winner's copy (`existingCopy`). The copy is never retried from scratch.
 */
import type { FastifyInstance, FastifyBaseLogger } from "fastify";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, max as sqlMax } from "drizzle-orm";
import { SIMPLESLIDES_MIME, type SimpleDeck } from "@simplesurface/shared";
import { documents, images, workspaces, workspaceMembers } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { copyGcsObject, duplicateDocumentStoragePath } from "../../routes/documents/index.js";
import { deckForCopy } from "./deck-share.js";
import { deleteFile, putFile } from "../file-store.js";
import { kitBytes, kitPath, type SlideKit } from "../../simpleslides/deck.js";
import { readDeckKit } from "../../simpleslides/store.js";
import { deckWithoutKit, kitForCopy } from "../../simpleslides/share-kit.js";
import { carryPictures } from "../../simpleslides/pictures.js";
import {
  freshYjsState,
  imageIdsInDoc,
  publicSimpleDocJSON,
  withImageIds,
} from "./simpledoc-share.js";
import { createSimpleDocRow } from "../simpledoc/create-row.js";
import { imageGcsPath } from "../image-storage.js";
import type { ImageMimeType } from "../image-probe.js";
import { loadSharedDeck, loadSharedSimpleDoc, type DocRef } from "./shared-doc.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
// Mirrors documents/index.ts's `useGCS` — same "is GCS actually configured in this env" signal. `copyGcsObject` is
// already gated on it and no-ops otherwise; `deleteGcsObject` must match, or the race-loser cleanup below would try to
// reach real GCS (and fail on credentials) in any env where phase 2's copy was itself a no-op.
const useGCS = !!process.env.GCS_BUCKET_NAME || !!process.env.K_SERVICE;

/**
 * Best-effort cleanup for the race-loser path. `ignoreNotFound` — the object may never have been created (GCS
 * unconfigured in this env) or may already be gone; either way there's nothing to do.
 */
async function deleteGcsObject(objectPath: string | null): Promise<void> {
  if (!objectPath || !useGCS) return;
  const { Storage } = await import("@google-cloud/storage");
  await new Storage().bucket(BUCKET_NAME).file(objectPath).delete({ ignoreNotFound: true });
}

/** What the new workspace is attributed to (its unique index is the race backstop), or none (a publish snapshot). */
type CopyOrigin = { shareId: string } | { publicationItemId: string } | null;

const ORIGIN_INDEX = {
  share: "workspaces_created_from_share_owner_unique",
  item: "workspaces_created_from_publication_item_owner_unique",
} as const;

function originColumn(origin: Exclude<CopyOrigin, null>) {
  return "shareId" in origin
    ? { col: workspaces.createdFromShareId, id: origin.shareId }
    : { col: workspaces.createdFromPublicationItemId, id: origin.publicationItemId };
}

/**
 * The caller's copy already made from `origin`, or null. A workspace row with no document row would mean phase 3
 * partially failed on a prior attempt (it's one transaction, so this shouldn't happen): null, so a fresh copy is made
 * rather than a broken one returned.
 */
export async function existingCopy(
  fastify: FastifyInstance,
  origin: Exclude<CopyOrigin, null>,
  callerId: string
): Promise<{ workspaceId: string; documentId: string } | null> {
  const { col, id } = originColumn(origin);
  const [ws] = await fastify.adminDb
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(col, id), eq(workspaces.ownerId, callerId)))
    .limit(1);
  if (!ws) return null;
  const [doc] = await fastify.adminDb
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.workspaceId, ws.id))
    .limit(1);
  return doc ? { workspaceId: ws.id, documentId: doc.id } : null;
}

type CopyResult =
  | { status: "not_found" }
  | { status: "created"; workspaceId: string; documentId: string }
  /** Another call for the same (origin, caller) landed first: read its copy with `existingCopy`. */
  | { status: "race_lost"; error: unknown };

export async function copyDocumentToNewWorkspace(
  fastify: FastifyInstance,
  args: {
    source: DocRef;
    callerId: string;
    callerOrgId: string;
    origin: CopyOrigin;
    /** The new workspace's name; default: the document's title. */
    workspaceName?: string;
    /** "archived" for a publish snapshot: out of the owner's list, kept whole. Default "active". */
    workspaceStatus?: "active" | "archived";
    log: FastifyBaseLogger;
    /** Fields for this copy's log lines (the share's id, the item's). */
    logFields?: Record<string, unknown>;
  }
): Promise<CopyResult> {
  const { source, callerId, callerOrgId, origin, log } = args;
  const logFields = args.logFields ?? {};

  const [sourceDoc] = await fastify.adminDb
    .select()
    .from(documents)
    .where(and(eq(documents.id, source.documentId), isNull(documents.deletedAt)))
    .limit(1);
  if (!sourceDoc) return { status: "not_found" };

  // A simpledoc: its content (without filing marks) and the pictures it shows from its own workspace.
  const isSimpleDoc = sourceDoc.format === "simpledoc";
  let simpleDocJson: ReturnType<typeof publicSimpleDocJSON> | null = null;
  let sourceImages: Array<typeof images.$inferSelect> = [];
  if (isSimpleDoc) {
    const sd = await loadSharedSimpleDoc(fastify, source);
    if (!sd) return { status: "not_found" };
    simpleDocJson = publicSimpleDocJSON(sd.json);
    const imageIds = [...imageIdsInDoc(simpleDocJson)];
    if (imageIds.length) {
      sourceImages = await fastify.adminDb
        .select()
        .from(images)
        .where(and(inArray(images.id, imageIds), eq(images.workspaceId, source.workspaceId)));
    }
  }

  // A deck: the deck as stored now, without Moe's changes waiting for Keep or Undo (deckForCopy), and a kit cut down to
  // what its pages cite (simpleslides/share-kit.ts): never the owner's chat, files or other research. The kit is the
  // one the same stored copy names (one moment for both). With no kit, or one that can't be cut so every page draws
  // the same, the copy reads but can't be redrawn.
  const isDeck = sourceDoc.format === "simpleslides";
  let copiedDeck: SimpleDeck | null = null;
  let copiedKit: SlideKit | null = null;
  if (isDeck) {
    const shared = await loadSharedDeck(fastify, source);
    if (!shared) return { status: "not_found" };
    const base = deckForCopy(shared.deck);
    const kit = await readDeckKit(sourceDoc.workspaceId, sourceDoc.id, shared.deck).catch(
      () => null
    );
    const cut = kit
      ? kitForCopy(base, kit, (why) => log.warn({ ...logFields, why }, "share_copy_without_kit"))
      : null;
    copiedDeck = cut ? cut.deck : deckWithoutKit(base);
    copiedKit = cut ? cut.kit : null;
  }
  const deckBytes = copiedDeck ? Buffer.from(JSON.stringify(copiedDeck)) : null;

  // Phase 2 — no transaction, no DB connection held.
  const newWorkspaceId = randomUUID();
  const newDocId = randomUUID();
  const newFileId = sourceDoc.fileId ? randomUUID() : null;
  // A deck's copy gets a name of its own: the source may be a working copy of hand edits ("…-work.json"), and a copy
  // named so would be taken for one (simpleslides/store.ts) and replaced, unversioned, by the first hand save.
  const newStoragePath = isSimpleDoc
    ? null
    : isDeck
      ? `workspaces/${newWorkspaceId}/duplicated-documents/${newDocId}/deck.json`
      : duplicateDocumentStoragePath(newWorkspaceId, newDocId, sourceDoc.storagePath);
  // The copy's own cut kit (read by workspace and document id), so the copier can change the deck and Moe redraw it.
  let newKitPath: string | null = null;
  if (deckBytes && newStoragePath) {
    await putFile(newStoragePath, deckBytes, SIMPLESLIDES_MIME);
    if (copiedKit) {
      const { sha, bytes } = kitBytes(copiedKit);
      newKitPath = kitPath(newWorkspaceId, newDocId, sha);
      if (newKitPath) await putFile(newKitPath, bytes, "application/json");
    }
    // Its pictures, stored beside the copy as beside the deck (only those the copy's pages place).
    if (copiedDeck?.pictures)
      await carryPictures(
        copiedDeck,
        { workspaceId: source.workspaceId, documentId: source.documentId },
        { workspaceId: newWorkspaceId, documentId: newDocId }
      );
  } else {
    await copyGcsObject(sourceDoc.storagePath, newStoragePath);
  }

  const imageCopies = sourceImages.map((img) => {
    const id = randomUUID();
    return {
      from: img,
      row: {
        id,
        workspaceId: newWorkspaceId,
        gcsPath: imageGcsPath(newWorkspaceId, id, img.mimeType as ImageMimeType),
        mimeType: img.mimeType,
        sizeBytes: img.sizeBytes,
        widthPx: img.widthPx,
        heightPx: img.heightPx,
        uploadedByUserId: callerId,
      },
    };
  });
  for (const c of imageCopies) await copyGcsObject(c.from.gcsPath, c.row.gcsPath);
  const copiedYjs = simpleDocJson
    ? freshYjsState(
        withImageIds(simpleDocJson, new Map(imageCopies.map((c) => [c.from.id, c.row.id])))
      )
    : null;

  const attribution =
    origin === null
      ? {}
      : "shareId" in origin
        ? { createdFromShareId: origin.shareId }
        : { createdFromPublicationItemId: origin.publicationItemId };

  // Phase 3 — short transaction, RLS-scoped to the caller.
  try {
    const made = await withRLS(fastify.db, { userId: callerId, orgId: callerOrgId }, async (tx) => {
      const [createdWorkspace] = await tx
        .insert(workspaces)
        .values({
          id: newWorkspaceId,
          name: args.workspaceName ?? sourceDoc.title,
          ownerId: callerId,
          orgId: callerOrgId,
          ...(args.workspaceStatus ? { status: args.workspaceStatus } : {}),
          ...attribution,
        })
        .returning();

      // Same top-level (non-foldered) position calc as POST /workspaces — a copied workspace lands in the caller's
      // loose top-level list, same as any other newly created one.
      const [{ tail }] = await tx
        .select({ tail: sqlMax(workspaceMembers.position) })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.userId, callerId), isNull(workspaceMembers.folderId)));
      const nextPosition = tail == null ? 0 : tail + 1;

      await tx.insert(workspaceMembers).values({
        workspaceId: createdWorkspace.id,
        userId: callerId,
        role: "owner",
        position: nextPosition,
      });

      if (copiedYjs) {
        if (imageCopies.length) await tx.insert(images).values(imageCopies.map((c) => c.row));
        const createdSimpleDoc = await createSimpleDocRow(tx, {
          workspaceId: createdWorkspace.id,
          userId: callerId,
          title: sourceDoc.title,
          yjsState: copiedYjs,
        });
        return { workspaceId: createdWorkspace.id, documentId: createdSimpleDoc.id };
      }

      const [createdDoc] = await tx
        .insert(documents)
        .values({
          id: newDocId,
          workspaceId: createdWorkspace.id,
          title: sourceDoc.title,
          format: sourceDoc.format,
          mimeType: sourceDoc.mimeType,
          sizeBytes: deckBytes ? deckBytes.length : sourceDoc.sizeBytes,
          storagePath: newStoragePath,
          fileId: newFileId,
          uploadedBy: callerId,
          position: 0,
          version: 1,
          updatedBy: callerId,
        })
        .returning();

      return { workspaceId: createdWorkspace.id, documentId: createdDoc.id };
    });
    return { status: "created", ...made };
  } catch (err) {
    if (!isUniqueViolation(err, ORIGIN_INDEX.share) && !isUniqueViolation(err, ORIGIN_INDEX.item)) {
      throw err;
    }

    // Lost the race — another concurrent call for this same (origin, caller) already landed. Clean up what phase 2
    // stored for us; nothing will ever reference it. A deck's copy and its kit went through the file store
    // (simpleslides/store.ts); the rest straight to GCS.
    const failed = (orphan: string) => (cleanupErr: unknown) =>
      log.error({ err: cleanupErr, path: orphan }, "share_copy_orphan_cleanup_failed");
    for (const orphan of deckBytes ? [newStoragePath, newKitPath] : []) {
      if (orphan) await deleteFile(orphan).catch(failed(orphan));
    }
    for (const orphan of [
      ...(deckBytes ? [] : [newStoragePath]),
      ...imageCopies.map((c) => c.row.gcsPath),
    ]) {
      await deleteGcsObject(orphan).catch(failed(String(orphan)));
    }
    return { status: "race_lost", error: err };
  }
}
