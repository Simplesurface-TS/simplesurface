/**
 * Decks S4: the runner's services for changing slides of a deck in place (lib/file-jobs.ts FileServices), on Postgres
 * and the file store.
 *
 *   fileOf          the deck's name and format, under the caller's RLS.
 *   readVersions    its earlier stored copies (file_versions, member-readable under RLS), newest first.
 *   heldBy          the check-out line when someone else holds it (the offer is refused in its words).
 *   checkOut        the K7 lease for the job, in every workspace (a workspace of one included); given back when the
 *                   job ends, without a version of its own (the save keeps the versions).
 *   editRunning     a change to this file already running.
 *   polishing       the job that made this deck still polishing it (deck latency PR 2: opened early).
 *   replaceDocument the changed file saved over the same documents row: a new stored copy, version + 1, and the
 *                   versions kept (the copy before, once, then this one), exactly as the editor's save does.
 */
import type { FastifyInstance } from "fastify";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { documents, fileJobs, fileVersions } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getFile } from "../../lib/file-store.js";
import {
  finishExpired,
  leaseMs,
  leaseWire,
  letGo,
  liveLeaseOf,
  recordFileVersion,
  takeLease,
} from "../../lib/collab/leases.js";
import { collabLines } from "../../moe-content/collab.js";
import { fill } from "../../moe-content/store.js";
import { moeEditOf, moeEditsIn } from "../../lib/deck-edit-hold.js";
import { staleAfterMs, type FileJobRecord, type FileServices } from "../../lib/file-jobs.js";
import { flushEditor } from "../../lib/onlyoffice/force-save.js";
import type { RunPersistContext } from "./persistence.js";
import { readDeckAt, readDeckKit, saveDeck, StaleDeck } from "../../simpleslides/store.js";
import { polishSaved, type EarlyMark } from "../../simpleslides/polish.js";
import { deckSha, simpleChangeLines } from "../../simpleslides/change.js";
import { AgentError, type AgentResult } from "../../document-agents/types.js";

type DeckEditServices = Required<
  Pick<
    FileServices,
    | "fileOf"
    | "readVersions"
    | "heldBy"
    | "checkOut"
    | "editRunning"
    | "replaceDocument"
    | "flushEditor"
    | "releaseStaleHold"
    | "readKit"
    | "polishDeck"
    | "polishing"
  >
>;

/**
 * Decks S4b: the check-out a change to slides took, given back when its job was cut off (the stale check, on read or
 * at boot). Only the job owner's own lease on that file goes.
 */
export const releaseStaleHoldFor =
  (fastify: FastifyInstance) =>
  async (job: Pick<FileJobRecord, "userId" | "detail">): Promise<void> => {
    const fileId = job.detail.editing?.fileId;
    if (fileId) await letGo(fastify, { itemId: fileId, holder: job.userId });
  };

/** Decks S4b: an open editor's unsaved work on the file saved, and waited for (lib/onlyoffice/force-save.ts). */
const flushFor =
  (
    fastify: FastifyInstance,
    /** A turn's flush: bounded short, and asked only of a file the Office editor opens. */
    turn?: { timeoutMs: number; commandMs: number }
  ) =>
  async (workspaceId: string, documentId: string): Promise<"none" | "saved" | "pending"> => {
    const db = fastify.adminDb;
    const url = process.env.ONLYOFFICE_URL ?? "";
    if (!db || !url) return "none";
    const read = async () => {
      const [d] = await db
        .select({
          fileId: documents.fileId,
          version: documents.version,
          format: documents.format,
          replacedVersion: documents.replacedVersion,
        })
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
        .limit(1);
      return d ?? null;
    };
    const first = await read();
    // Only an Office file has an editing session on the Document Server (a simpledoc, a PDF or a picture has none).
    if (!first?.fileId || (turn && !OFFICE.has(first.format))) return "none";
    // A change Moe is making to the file holds it: a save meanwhile is kept aside and never moves the file's version, so
    // a turn would only wait out its bound. It reads the file as it stands (the job's own record, lib/deck-edit-hold.ts).
    if (turn && (await moeEditOf(db, documentId).catch(() => null))) return "none";
    return flushEditor(first.fileId, {
      url,
      secret: process.env.ONLYOFFICE_JWT_SECRET ?? "",
      readVersion: async () => (await read())?.version ?? null,
      // A session opened before Moe's last change holds the copy from before it: its save is kept aside and never moves
      // the version, so it is not asked (it would only be waited out).
      ...(first.replacedVersion ? { floor: first.replacedVersion } : {}),
      ...(turn ?? {}),
    });
  };

/** The formats the Office editor opens. */
const OFFICE = new Set(["pptx", "docx", "xlsx"]);

/**
 * Walk 5 Nov, Check A: a Moe turn reads the open editor's file as the analyst sees it. What the editor holds and has not
 * saved to the file yet (a slide added by hand: the editor says "All changes saved" of its own copy, and the file only
 * takes it on a force-save or when the editor closes) is saved first, so the read tool, an attached read and the change
 * card all read the deck with the analyst's slides in it, numbered as they see them. Bounded short (a turn waits at most
 * a few seconds); a save that doesn't land in time leaves the turn to read the file as it was, and Start saves again.
 */
export const flushOpenFileFor = (fastify: FastifyInstance) =>
  flushFor(fastify, { timeoutMs: 5_000, commandMs: 2_000 });

/** The change Moe is making to this file now, or null (a hand change to a simpleslides deck waits for it). */
export const moeEditOn = (fastify: FastifyInstance, documentId: string) =>
  fastify.adminDb
    ? moeEditOf(fastify.adminDb, documentId).catch(() => null)
    : Promise.resolve(null);

/** The changes Moe is making to files in this workspace now (the leases list carries Moe's line on each). */
export const moeEditsFor = (fastify: FastifyInstance, workspaceId: string) =>
  fastify.adminDb ? moeEditsIn(fastify.adminDb, workspaceId) : Promise.resolve(new Map());

export function deckEditServices(
  fastify: FastifyInstance,
  ctx: Pick<RunPersistContext, "userId" | "orgId">
): DeckEditServices {
  const fileOf = async (workspaceId: string, documentId: string) => {
    const [doc] = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({ title: documents.title, format: documents.format })
        .from(documents)
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.workspaceId, workspaceId),
            isNull(documents.deletedAt)
          )
        )
        .limit(1)
    );
    return doc ?? null;
  };
  /** The line Moe says when someone else has the file checked out (copy:collab.LINES moe_file_held). */
  const heldLine = async (
    holderRow: NonNullable<Awaited<ReturnType<typeof liveLeaseOf>>>,
    title: string
  ) =>
    fill(collabLines().moe_file_held, {
      name: (await leaseWire(fastify, holderRow)).holderName,
      file: title.replace(/\.pptx$/i, ""),
    });
  return {
    fileOf,
    flushEditor: flushFor(fastify),
    releaseStaleHold: releaseStaleHoldFor(fastify),
    async readVersions(workspaceId, documentId) {
      const rows = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ storagePath: fileVersions.storagePath })
          .from(fileVersions)
          .where(
            and(eq(fileVersions.documentId, documentId), eq(fileVersions.workspaceId, workspaceId))
          )
          .orderBy(desc(fileVersions.n))
      );
      return rows.map((r) => () => getFile(r.storagePath));
    },
    async heldBy(workspaceId, documentId, userId) {
      if (!fastify.adminDb) return null;
      await finishExpired(fastify, { itemIds: [documentId] }).catch(() => undefined);
      const now = await liveLeaseOf(fastify, documentId);
      if (!now || now.holderId === userId) return null;
      const file = await fileOf(workspaceId, documentId);
      return heldLine(now, file?.title ?? "the file");
    },
    async checkOut(workspaceId, documentId, userId) {
      // A bare test app has no privileged handle, and so no check-out to keep.
      if (!fastify.adminDb) return { ok: true, took: false, release: async () => undefined };
      await finishExpired(fastify, { itemIds: [documentId] });
      const before = await liveLeaseOf(fastify, documentId);
      const file = await fileOf(workspaceId, documentId);
      if (before && before.holderId !== userId)
        return { ok: false, line: await heldLine(before, file?.title ?? "the file") };
      // Theirs already (checked out in a workspace of two or more): Moe works under it and leaves it with them.
      const theirs = before?.holderId === userId;
      const got = await takeLease(fastify, {
        itemId: documentId,
        workspaceId,
        itemType: "file",
        userId,
        ms: leaseMs(),
      });
      if (!got) {
        const other = await liveLeaseOf(fastify, documentId);
        return {
          ok: false,
          line: other
            ? await heldLine(other, file?.title ?? "the file")
            : fill(collabLines().moe_file_held, {
                name: "Someone",
                file: file?.title ?? "the file",
              }),
        };
      }
      return {
        ok: true,
        took: !theirs,
        release: async () => {
          if (!theirs) await letGo(fastify, { itemId: documentId, holder: userId });
        },
      };
    },
    readKit: (workspaceId, documentId, deck) => readDeckKit(workspaceId, documentId, deck),
    polishDeck: (job, early, made) => polishSimpleDeck(fastify, ctx, job, early, made),
    async editRunning(_workspaceId, documentId) {
      if (!fastify.adminDb) return false;
      return !!(await moeEditOf(fastify.adminDb, documentId));
    },
    async polishing(workspaceId, documentId) {
      // Across the workspace (any member's make job), as editRunning reads the hold.
      if (!fastify.adminDb) return false;
      const [row] = await fastify.adminDb
        .select({ id: fileJobs.id })
        .from(fileJobs)
        .where(
          and(
            eq(fileJobs.workspaceId, workspaceId),
            eq(fileJobs.kind, "job"),
            eq(fileJobs.status, "running"),
            // A job whose beat went stale is not polishing any more (the sweep or a read ends it done).
            sql`${fileJobs.heartbeatAt} > now() - make_interval(secs => ${staleAfterMs() / 1000})`,
            sql`${fileJobs.detail}->'early'->>'documentId' = ${documentId}`
          )
        )
        .limit(1);
      return !!row;
    },
    async replaceDocument(job, documentId, made, storagePath) {
      // The caller's access first (under RLS): the file is in this workspace and can be written by them.
      const doc = await withRLS(fastify.db, ctx, async (tx) => {
        const [d] = await tx
          .select({
            id: documents.id,
            format: documents.format,
            storagePath: documents.storagePath,
            sizeBytes: documents.sizeBytes,
            uploadedBy: documents.uploadedBy,
          })
          .from(documents)
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.workspaceId, job.workspaceId),
              isNull(documents.deletedAt)
            )
          )
          .limit(1);
        return d ?? null;
      });
      if (doc?.format === "simpleslides")
        return replaceSimpleDeck(fastify, ctx, job, documentId, made);
      if (!doc || doc.format !== "pptx") throw new Error("the slides file is gone");
      const db = fastify.adminDb ?? fastify.db;
      return db.transaction(async (raw) => {
        const tx = raw as unknown as typeof db;
        // The versions: the copy before, once (a file Moe made has none yet), then this one. Versions are written on
        // the privileged handle only (migration 0134).
        // The copy before may already be a version (an editor save, or a save that landed while Moe worked: S4b).
        const [any] = doc.storagePath
          ? await tx
              .select({ n: fileVersions.n })
              .from(fileVersions)
              .where(
                and(
                  eq(fileVersions.documentId, documentId),
                  eq(fileVersions.storagePath, doc.storagePath)
                )
              )
              .orderBy(desc(fileVersions.n))
              .limit(1)
          : [];
        let earlier: number | null = any ? any.n : null;
        if (earlier === null && doc.storagePath)
          earlier = await recordFileVersion(tx, {
            documentId,
            workspaceId: job.workspaceId,
            storagePath: doc.storagePath,
            sizeBytes: doc.sizeBytes,
            reason: "save",
            userId: doc.uploadedBy ?? null,
          });
        await tx
          .update(documents)
          .set({
            storagePath,
            sizeBytes: made.bytes.length,
            // The OnlyOffice cache key folds the version in: an editor opened after this reads the new file.
            version: sql`${documents.version} + 1`,
            // Walk 5 Nov b: an editor session opened before this (keyed below the new version) holds the copy from
            // before the change; its saves are kept as versions and never written over this (the save callback).
            replacedVersion: sql`${documents.version} + 1`,
            lastSaveError: null,
            updatedAt: new Date(),
            updatedBy: job.userId,
            // A new title: the file's name follows it.
            ...(made.replaces?.rename ? { title: made.replaces.rename } : {}),
          })
          .where(eq(documents.id, documentId));
        await recordFileVersion(tx, {
          documentId,
          workspaceId: job.workspaceId,
          storagePath,
          sizeBytes: made.bytes.length,
          reason: "save",
          userId: job.userId,
        });
        return { earlier };
      });
    },
  };
}

/** The longest note a version row keeps (store.ts saveDeck). */
const NOTE_CHARS = 200;

/**
 * A simpleslides deck changed by asking (simpleslides/change.ts), saved as a new version of the same document
 * (store.ts saveDeck: the copy before kept once, this one a "moe" version with the card's line), only when the deck
 * stored now is the one the change read; else nothing is written and the job fails in plain words. A new title renames
 * the document in the same breath.
 */
async function replaceSimpleDeck(
  fastify: FastifyInstance,
  ctx: Pick<RunPersistContext, "userId" | "orgId">,
  job: FileJobRecord,
  documentId: string,
  made: AgentResult
): Promise<{ earlier: number | null; now?: number }> {
  const [doc] = await withRLS(fastify.db, ctx, (tx) =>
    tx
      .select({
        storagePath: documents.storagePath,
        sizeBytes: documents.sizeBytes,
        version: documents.version,
        uploadedBy: documents.uploadedBy,
        updatedBy: documents.updatedBy,
        updatedAt: documents.updatedAt,
      })
      .from(documents)
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.workspaceId, job.workspaceId),
          isNull(documents.deletedAt)
        )
      )
      .limit(1)
  );
  if (!doc) throw new Error("the deck is gone");
  const lines = simpleChangeLines();
  const now = doc.storagePath ? await getFile(doc.storagePath) : null;
  const basedOn = made.replaces?.basedOn;
  if (!now || !(await readDeckAt(doc.storagePath)) || (basedOn && deckSha(now) !== basedOn))
    throw new AgentError(lines.changed_meanwhile);
  const line = made.replaces?.line ?? "";
  try {
    const saved = await saveDeck(fastify, {
      documentId,
      workspaceId: job.workspaceId,
      expect: doc.version,
      before: doc,
      deck: made.bytes,
      reason: "moe",
      note: line.length > NOTE_CHARS ? `${line.slice(0, NOTE_CHARS - 1).trimEnd()}…` : line || null,
      userId: job.userId,
      // A new title renames the document in the same write as the version.
      ...(made.replaces?.rename ? { title: made.replaces.rename } : {}),
    });
    return { earlier: saved.earlier, now: saved.n };
  } catch (err) {
    if (err instanceof StaleDeck) throw new AgentError(lines.changed_meanwhile);
    throw err;
  }
}

/**
 * Deck latency PR 2: the finished deck saved over the deck the job saved early, as one version ("moe"), on the
 * documents row and the file store (simpleslides/polish.ts polishSaved has the rule).
 */
async function polishSimpleDeck(
  fastify: FastifyInstance,
  ctx: Pick<RunPersistContext, "userId" | "orgId">,
  job: FileJobRecord,
  early: EarlyMark,
  made: AgentResult
): Promise<{ applied: string[]; skipped: string[]; gone?: true }> {
  let row: {
    storagePath: string | null;
    sizeBytes: number;
    uploadedBy: string | null;
    updatedBy: string | null;
    updatedAt: Date | null;
  } | null = null;
  return polishSaved(
    {
      read: async () => {
        const [doc] = await withRLS(fastify.db, ctx, (tx) =>
          tx
            .select({
              storagePath: documents.storagePath,
              sizeBytes: documents.sizeBytes,
              version: documents.version,
              uploadedBy: documents.uploadedBy,
              updatedBy: documents.updatedBy,
              updatedAt: documents.updatedAt,
            })
            .from(documents)
            .where(
              and(
                eq(documents.id, early.documentId),
                eq(documents.workspaceId, job.workspaceId),
                isNull(documents.deletedAt)
              )
            )
            .limit(1)
        );
        const bytes = doc?.storagePath ? await getFile(doc.storagePath) : null;
        if (!doc || !bytes) return null;
        row = doc;
        return { version: doc.version, bytes };
      },
      kit: (deck) => readDeckKit(job.workspaceId, early.documentId, deck),
      save: async (expect, deck) => {
        await saveDeck(fastify, {
          documentId: early.documentId,
          workspaceId: job.workspaceId,
          expect,
          before: row!,
          deck,
          reason: "moe",
          note: null,
          userId: job.userId,
        });
      },
    },
    early,
    made.bytes
  );
}
