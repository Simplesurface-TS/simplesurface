/**
 * A changed file saved as a new version: the one lifecycle every file format shares (K7 versions, migration 0134; the
 * reasons and notes of 0141). Copy-on-write, as the editor's own saves are: the new bytes get their own object in the
 * document's versions folder, the documents row points at it (version + 1, only from the version the caller read), and a
 * file_versions row records it with its reason and note. The copy before the first change gets its own row once (a file
 * Moe made has none), so every state the file was in is a version.
 *
 * Format-neutral: a simplesheet's Moe change and its undo save through here (reasons "moe" and "undo"). A deck's saves
 * go through simpleslides/store.ts saveDeck, which does the same for a deck's JSON; the two can share this once the deck
 * builder's work lands.
 *
 * `replaced`: the change was Moe's, made while an editing session may hold the copy before it. The row's
 * replaced_version is set to the new version, so such a session's saves are kept aside as versions and never become the
 * file (onlyoffice-config.ts staleAfterReplace), and an editor opened after reads the new copy (its key carries the
 * version).
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, desc, eq, sql } from "drizzle-orm";
import { documents, fileVersions, type FileVersionReason } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { putFile } from "../file-store.js";
import { recordFileVersion } from "./leases.js";

/** The save lost a race: the documents row is no longer at the version the caller read. */
export class StaleFile extends Error {
  constructor() {
    super("stale");
  }
}

const copyPath = (workspaceId: string, documentId: string, ext: string) =>
  `workspaces/${workspaceId}/file-versions/${documentId}/${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;

export async function saveFileVersion(
  fastify: FastifyInstance,
  input: {
    documentId: string;
    workspaceId: string;
    /** documents.version as the caller read it. */
    expect: number;
    /** The row's stored copy as the caller read it (it gets its own version row once). */
    before: { storagePath: string | null; sizeBytes: number; uploadedBy: string | null };
    bytes: Buffer;
    mime: string;
    ext: string;
    reason: FileVersionReason;
    /** Code's line for the change, at most 200 characters. */
    note: string | null;
    userId: string;
    replaced?: boolean;
  }
): Promise<{ version: number; n: number; storagePath: string }> {
  const storagePath = copyPath(input.workspaceId, input.documentId, input.ext);
  await putFile(storagePath, input.bytes, input.mime);
  const db = fastify.adminDb ?? fastify.db;
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const [moved] = await tx
      .update(documents)
      .set({
        storagePath,
        sizeBytes: input.bytes.length,
        version: sql`${documents.version} + 1`,
        lastSaveError: null,
        updatedAt: new Date(),
        updatedBy: input.userId,
        ...(input.replaced ? { replacedVersion: sql`${documents.version} + 1` } : {}),
      })
      .where(and(eq(documents.id, input.documentId), eq(documents.version, input.expect)))
      .returning({ version: documents.version });
    if (!moved) throw new StaleFile();
    const b = input.before.storagePath;
    if (b) {
      const [had] = await tx
        .select({ n: fileVersions.n })
        .from(fileVersions)
        .where(and(eq(fileVersions.documentId, input.documentId), eq(fileVersions.storagePath, b)))
        .orderBy(desc(fileVersions.n))
        .limit(1);
      if (!had)
        await recordFileVersion(tx, {
          documentId: input.documentId,
          workspaceId: input.workspaceId,
          storagePath: b,
          sizeBytes: input.before.sizeBytes,
          reason: "save",
          userId: input.before.uploadedBy,
        });
    }
    const n = await recordFileVersion(tx, {
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      storagePath,
      sizeBytes: input.bytes.length,
      reason: input.reason,
      userId: input.userId,
      note: input.note?.slice(0, 200) ?? null,
    });
    return { version: moved.version, n, storagePath };
  });
}

/**
 * A file Moe made, its first version: a "moe" row numbered 1 for the copy as made (walk 18 Nov: it read "Saved by" the
 * analyst). The lazy first-version writers above skip a copy that already has a row, so it is never written twice.
 */
export async function recordMadeVersion(
  fastify: FastifyInstance,
  input: {
    documentId: string;
    workspaceId: string;
    storagePath: string;
    sizeBytes: number;
    userId: string;
  }
): Promise<number> {
  return recordFileVersion(fastify.adminDb ?? fastify.db, { ...input, reason: "moe" });
}
