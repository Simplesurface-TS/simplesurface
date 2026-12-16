/**
 * K7 — check-out. One person at a time edits a simpledoc or an uploaded Word, Excel or PowerPoint file in a workspace
 * of two or more people; everyone else reads the last saved version. A workspace of one edits as before: no lease.
 *
 * - Acquire is ONE statement (`acquireLease`): INSERT … ON CONFLICT (item_id) DO UPDATE … WHERE the row has expired or
 *   is the caller's. The caller holds it when the row that comes back is theirs; a refused one returns nothing, so a
 *   second read names who holds it. Two people pressing Check out at once: one holder.
 * - A lease ends by check-in (the holder), release (the holder or the owner) or expiry (setting:collab.lock_hours).
 *   Each writes a version of what was there (`endLease`): a simpledoc version with a check-in number, exempt from the
 *   newest-50 prune; for an Office file, a file_versions row on the copy that was current (every save keeps its own).
 * - Expiry is lazy: a row whose expires_at has passed is free. The version is written the first time the lapse is
 *   seen: the workspace's lease list, an acquire, the minute's socket re-check (`finishExpired`). Its DELETE claims
 *   each lapsed row once, on whichever instance gets there first.
 *
 * The tables are written only here, on the privileged handle, after the caller's route checked the role under RLS
 * (migration 0134 revokes writes from the runtime roles). After any change the document's sockets on this instance
 * are closed so they reopen under the new rights (others follow within the minute's re-check).
 *
 * Collaboration S3: every change also writes the workspace's `leases` room pointer (canvas-live.ts publishRoomChange),
 * so every member's open document, lock marker and check-out bar read the check-outs again at once, not only the
 * holder's (whose simpledoc socket is reset) and not only on the next focus.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import * as Y from "yjs";
import { deriveSnapshot } from "@simplesurface/simpledoc";
import type { ItemLease, LeaseItemType } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import {
  documents,
  fileVersions,
  itemLeases,
  simpleDocs,
  simpleDocVersions,
  users,
  workspaceMembers,
  type FileVersionReason,
  type ItemLeaseRow,
} from "../../db/schema.js";
import { collabLines, collabLockHours } from "../../moe-content/collab.js";
import { fill } from "../../moe-content/store.js";
import { closeSimpledocConnections, peekSimpledocHocuspocus } from "../simpledoc/hocuspocus.js";
import { publishRoomChange } from "./canvas-live.js";

/** The Office formats check-out covers. */
const OFFICE = new Set(["docx", "xlsx", "pptx"]);

/**
 * What a document's check-out is on, or null when it has none (a PDF, an image). A simpleslides deck is a file: one
 * stored JSON file, a new object on every change, its versions file_versions rows (editing, phase 0).
 */
export function leaseTypeOf(format: string): LeaseItemType | null {
  if (format === "simpledoc") return "simpledoc";
  return OFFICE.has(format) || format === "simpleslides" ? "file" : null;
}

/** How long a lease lasts, in hours (setting:collab.lock_hours, at least one). */
export const lockHours = (): number => Math.max(1, collabLockHours());

/** How long a lease lasts, in ms. */
export const leaseMs = (): number => lockHours() * 3_600_000;

/** People (not invites) in the workspace: check-out applies from two. */
async function memberCount(db: Database, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspaceId));
  return row?.n ?? 0;
}

/** A person's name as People shows it: their name, else their address. */
async function nameOf(db: Database, userId: string): Promise<string> {
  const [u] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return u?.name?.trim() || u?.email || "Someone";
}

async function toWire(db: Database, row: ItemLeaseRow): Promise<ItemLease> {
  return {
    itemId: row.itemId,
    itemType: row.itemType,
    holderId: row.holderId,
    holderName: await nameOf(db, row.holderId),
    acquiredAt: row.acquiredAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** The item's live lease (not expired), or null. */
async function liveLease(db: Database, itemId: string): Promise<ItemLeaseRow | null> {
  const [row] = await db
    .select()
    .from(itemLeases)
    .where(and(eq(itemLeases.itemId, itemId), gte(itemLeases.expiresAt, sql`now()`)))
    .limit(1);
  return row ?? null;
}

/**
 * Take the item's lease for `userId`, in one statement. Taking your own again extends it (from now); an expired one is
 * taken over. Returns the row when the caller holds it, else null (someone else holds a live one).
 */
export async function acquireLease(
  db: Database,
  input: {
    itemId: string;
    workspaceId: string;
    itemType: LeaseItemType;
    userId: string;
    ms: number;
  }
): Promise<ItemLeaseRow | null> {
  const rows = await db.execute(sql`
    INSERT INTO item_leases (item_id, workspace_id, item_type, holder_id, acquired_at, expires_at)
    VALUES (${input.itemId}, ${input.workspaceId}, ${input.itemType}, ${input.userId}, now(),
            now() + ${`${Math.round(input.ms)} milliseconds`}::interval)
    ON CONFLICT (item_id) DO UPDATE SET
      holder_id = EXCLUDED.holder_id,
      item_type = EXCLUDED.item_type,
      acquired_at = CASE WHEN item_leases.holder_id = EXCLUDED.holder_id AND item_leases.expires_at >= now()
                         THEN item_leases.acquired_at ELSE EXCLUDED.acquired_at END,
      expires_at = EXCLUDED.expires_at
    WHERE item_leases.expires_at < now() OR item_leases.holder_id = EXCLUDED.holder_id
    RETURNING item_id, workspace_id, item_type, holder_id, acquired_at, expires_at
  `);
  const r = (rows as unknown as Array<Record<string, unknown>>)[0];
  if (!r || r.holder_id !== input.userId) return null;
  return {
    itemId: String(r.item_id),
    workspaceId: String(r.workspace_id),
    itemType: r.item_type as LeaseItemType,
    holderId: String(r.holder_id),
    acquiredAt: new Date(r.acquired_at as string),
    expiresAt: new Date(r.expires_at as string),
  };
}

type LeaseEnd = "checkin" | "released" | "expired";

/** The words a version carries when the analyst gave none. */
const END_WORDS: Record<LeaseEnd, string> = {
  checkin: "Checked in",
  released: "Released by the owner",
  expired: "Released after the check-out ran out",
};

/**
 * Write the version a lease's end leaves behind: what the item holds now. A simpledoc: the live document if this
 * instance has it open, else the stored state; a version with the next check-in number. An Office file: a row on its
 * current stored copy. Returns the check-in number, or null when there was nothing to keep (an Office file never saved).
 */
async function writeLeaseVersion(
  db: Database,
  row: Pick<ItemLeaseRow, "itemId" | "workspaceId" | "itemType" | "holderId">,
  end: LeaseEnd,
  note: string | null
): Promise<number | null> {
  const reason = (note?.trim() || END_WORDS[end]).slice(0, 200);
  if (row.itemType === "simpledoc") {
    const [doc] = await db
      .select({ yjsState: simpleDocs.yjsState, moeSectionHashes: simpleDocs.moeSectionHashes })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, row.itemId))
      .limit(1);
    if (!doc) return null;
    const live = peekSimpledocHocuspocus()?.documents.get(row.itemId);
    const state = live ? Y.encodeStateAsUpdate(live) : new Uint8Array(doc.yjsState);
    const snap = deriveSnapshot(state);
    const [ins] = await db
      .insert(simpleDocVersions)
      .values({
        documentId: row.itemId,
        yjsState: Buffer.from(state),
        contentJson: snap.json,
        wordCount: snap.wordCount,
        reason,
        createdBy: row.holderId,
        moeUpdateId: null,
        moeSectionHashes: doc.moeSectionHashes ?? {},
        checkinN: sql`(select coalesce(max(${simpleDocVersions.checkinN}), 0) + 1 from ${simpleDocVersions} where ${simpleDocVersions.documentId} = ${row.itemId})`,
      })
      .returning({ n: simpleDocVersions.checkinN });
    return ins?.n ?? null;
  }
  const [doc] = await db
    .select({ storagePath: documents.storagePath, sizeBytes: documents.sizeBytes })
    .from(documents)
    .where(eq(documents.id, row.itemId))
    .limit(1);
  if (!doc?.storagePath) return null;
  return recordFileVersion(db, {
    documentId: row.itemId,
    workspaceId: row.workspaceId,
    storagePath: doc.storagePath,
    sizeBytes: doc.sizeBytes,
    reason: end,
    userId: row.holderId,
    note: note?.trim() ? note.trim().slice(0, 200) : null,
  });
}

/** One file_versions row with the document's next number. Returns the number. */
export async function recordFileVersion(
  db: Database,
  input: {
    documentId: string;
    workspaceId: string;
    storagePath: string;
    sizeBytes: number;
    reason: FileVersionReason;
    userId: string | null;
    /** The analyst's words on a check-in, or code's line for a change (at most 200 characters). */
    note?: string | null;
  }
): Promise<number> {
  const [ins] = await db
    .insert(fileVersions)
    .values({
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      n: sql`(select coalesce(max(${fileVersions.n}), 0) + 1 from ${fileVersions} where ${fileVersions.documentId} = ${input.documentId})`,
      storagePath: input.storagePath,
      sizeBytes: input.sizeBytes,
      reason: input.reason,
      createdBy: input.userId,
      note: input.note ? input.note.slice(0, 200) : null,
    })
    .returning({ n: fileVersions.n });
  return ins!.n;
}

/**
 * End the item's live lease: check-in (only the holder's: `holder` given), release (the holder or the owner; the
 * route checked who), and write its version. Null when there was no live lease to end (or not the holder's).
 */
export async function endLease(
  fastify: FastifyInstance,
  input: {
    itemId: string;
    end: Exclude<LeaseEnd, "expired">;
    holder?: string;
    note?: string | null;
    /** Who ended it, for the room pointer (S3): the holder when given, else this. */
    by?: string;
  }
): Promise<{ lease: ItemLeaseRow; version: number | null } | null> {
  const conds = [eq(itemLeases.itemId, input.itemId), gte(itemLeases.expiresAt, sql`now()`)];
  if (input.holder) conds.push(eq(itemLeases.holderId, input.holder));
  // One transaction: the lease goes only with its version. If the version can't be written, the lease stays held
  // and the caller gets the error.
  const ended = await fastify.adminDb.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const [gone] = await tx
      .delete(itemLeases)
      .where(and(...conds))
      .returning();
    if (!gone) return null;
    const version = await writeLeaseVersion(tx, gone, input.end, input.note ?? null);
    return { lease: gone, version };
  });
  if (ended?.lease.itemType === "simpledoc")
    closeSimpledocConnections(fastify, [ended.lease.itemId]);
  if (ended)
    publishRoomChange(
      fastify,
      ended.lease.workspaceId,
      input.holder ?? input.by ?? "server",
      "leases"
    );
  return ended;
}

/**
 * Let go of the holder's lease without writing a version: a change Moe made to slides (decks S4) keeps its own
 * versions when it saves (the copy before, then the change), and one that changed nothing leaves nothing to keep.
 */
export async function letGo(
  fastify: FastifyInstance,
  input: { itemId: string; holder: string }
): Promise<void> {
  if (!fastify.adminDb) return;
  await fastify.adminDb
    .delete(itemLeases)
    .where(and(eq(itemLeases.itemId, input.itemId), eq(itemLeases.holderId, input.holder)));
}

/**
 * The lapsed leases among these items (or in this workspace): each is let go in its own transaction with its version,
 * so a lease leaves only with its version. A lapse whose version can't be written stays as it is (and is tried again
 * the next time it is seen); after trying every one, that error is thrown. Returns the leases finished.
 */
export async function finishExpired(
  fastify: FastifyInstance,
  where: { itemIds?: readonly string[]; workspaceId?: string }
): Promise<ItemLeaseRow[]> {
  const db = fastify.adminDb;
  const scope = where.workspaceId
    ? eq(itemLeases.workspaceId, where.workspaceId)
    : where.itemIds?.length
      ? sql`${itemLeases.itemId} in (${sql.join(
          where.itemIds.map((id) => sql`${id}`),
          sql`, `
        )})`
      : null;
  if (!scope) return [];
  const seen = await db
    .select({ itemId: itemLeases.itemId })
    .from(itemLeases)
    .where(and(scope, lt(itemLeases.expiresAt, sql`now()`)));
  const finished: ItemLeaseRow[] = [];
  let failure: unknown = null;
  for (const { itemId } of seen) {
    try {
      const row = await db.transaction(async (raw) => {
        const tx = raw as unknown as Database;
        // The DELETE claims the lapse: on whichever instance gets there first, once.
        const [gone] = await tx
          .delete(itemLeases)
          .where(and(eq(itemLeases.itemId, itemId), lt(itemLeases.expiresAt, sql`now()`)))
          .returning();
        if (!gone) return null;
        await writeLeaseVersion(tx, gone, "expired", null);
        return gone;
      });
      if (row) finished.push(row);
    } catch (err) {
      failure = err;
      fastify.log.error(
        { err, itemId },
        "collab: could not save the version of a lapsed check-out"
      );
    }
  }
  const docs = finished.filter((r) => r.itemType === "simpledoc").map((r) => r.itemId);
  if (docs.length) closeSimpledocConnections(fastify, docs);
  for (const workspaceId of new Set(finished.map((r) => r.workspaceId)))
    publishRoomChange(fastify, workspaceId, "server", "leases");
  if (failure) throw failure;
  return finished;
}

/**
 * Whether `userId` may write the item now, as the editors and the write paths ask: always in a workspace of one;
 * otherwise only the live holder. `holder` names someone else who holds it (for the line), when one does.
 */
export async function writeAccess(
  fastify: FastifyInstance,
  input: { itemId: string; workspaceId: string; userId: string }
): Promise<{ ok: boolean; team: boolean; holder: { id: string; name: string } | null }> {
  const db = fastify.adminDb;
  // A bare test app has no privileged handle, and so no check-out to read.
  if (!db) return { ok: true, team: false, holder: null };
  const team = (await memberCount(db, input.workspaceId)) > 1;
  const lease = await liveLease(db, input.itemId);
  if (lease && lease.holderId !== input.userId)
    return {
      ok: false,
      team,
      holder: { id: lease.holderId, name: await nameOf(db, lease.holderId) },
    };
  return { ok: !team || lease?.holderId === input.userId, team, holder: null };
}

/* ─────────────── for the routes: the same reads and the acquire, on this file's handle ─────────────── */

/** People (not invites) in the workspace: check-out applies from two. */
export const membersIn = (fastify: FastifyInstance, workspaceId: string) =>
  memberCount(fastify.adminDb, workspaceId);

/** The item's live lease (not expired), or null. */
export const liveLeaseOf = (fastify: FastifyInstance, itemId: string) =>
  liveLease(fastify.adminDb, itemId);

/** People's names as People shows them (their address when they have none), by id: who wrote each version. */
export async function namesOf(
  fastify: FastifyInstance,
  ids: readonly string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const id of new Set(ids)) out.set(id, await nameOf(fastify.adminDb, id));
  return out;
}

/** A lease as the web reads it, with the holder's name. */
export const leaseWire = (fastify: FastifyInstance, row: ItemLeaseRow) =>
  toWire(fastify.adminDb, row);

/** `acquireLease` on the server's handle; a lease taken tells the room (S3). */
export async function takeLease(
  fastify: FastifyInstance,
  input: Parameters<typeof acquireLease>[1]
): Promise<ItemLeaseRow | null> {
  const got = await acquireLease(fastify.adminDb, input);
  if (got) publishRoomChange(fastify, got.workspaceId, got.holderId, "leases");
  return got;
}

/* ───────────────────────── Moe: the lease for the turn ───────────────────────── */

/**
 * A Moe turn's leases. Before Moe writes a simpledoc or sends an edit of an Office file (`take`): in a workspace of
 * one, nothing; held by the asker, Moe writes into their session and leaves it to them; free, Moe checks it out for
 * the asker for the turn; held by someone else, the Moe-facing line (copy:collab.LINES) and nothing is written. At the
 * turn's end (`release`), each lease Moe took is checked in with the asker's name and the ask line, and let go.
 */
interface TurnLeases {
  /** Null: go ahead. A string: the line for Moe; nothing may be written. */
  take(documentId: string): Promise<string | null>;
  release(): Promise<void>;
}

export function createTurnLeases(
  fastify: FastifyInstance,
  input: { userId: string; ask: string }
): TurnLeases {
  const taken = new Set<string>();
  const heldLine = (name: string, type: LeaseItemType, title: string) => {
    const lines = collabLines();
    return type === "simpledoc"
      ? fill(lines.moe_doc_held, { name })
      : fill(lines.moe_file_held, { name, file: title });
  };
  return {
    async take(documentId) {
      if (taken.has(documentId)) return null;
      const db = fastify.adminDb;
      // A bare test app has no privileged handle, and so no check-out to keep.
      if (!db) return null;
      const [doc] = await db
        .select({
          workspaceId: documents.workspaceId,
          format: documents.format,
          title: documents.title,
        })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      const type = doc ? leaseTypeOf(doc.format) : null;
      if (!doc || !type) return null;
      if ((await memberCount(db, doc.workspaceId)) <= 1) return null;
      await finishExpired(fastify, { itemIds: [documentId] });
      const now = await liveLease(db, documentId);
      if (now?.holderId === input.userId) return null;
      if (now) return heldLine(await nameOf(db, now.holderId), type, doc.title);
      const got = await acquireLease(db, {
        itemId: documentId,
        workspaceId: doc.workspaceId,
        itemType: type,
        userId: input.userId,
        ms: leaseMs(),
      });
      if (!got) {
        const other = await liveLease(db, documentId);
        return heldLine(other ? await nameOf(db, other.holderId) : "Someone", type, doc.title);
      }
      taken.add(documentId);
      if (type === "simpledoc") closeSimpledocConnections(fastify, [documentId]);
      publishRoomChange(fastify, doc.workspaceId, input.userId, "leases");
      return null;
    },
    async release() {
      const note = `Moe: ${input.ask.replace(/\s+/g, " ").trim()}`.slice(0, 200);
      for (const itemId of taken) {
        try {
          await endLease(fastify, { itemId, end: "checkin", holder: input.userId, note });
        } catch (err) {
          fastify.log.error({ err, itemId }, "moe: could not check in a document after the turn");
        }
      }
      taken.clear();
    },
  };
}

/** The turn's leases, by its request: the in-process document port asks them before every simpledoc write. */
const turnLeasesByRequest = new WeakMap<object, TurnLeases>();

export function bindTurnLeases(request: FastifyRequest, leases: TurnLeases): void {
  turnLeasesByRequest.set(request, leases);
}

export function turnLeasesOf(request: FastifyRequest): TurnLeases | undefined {
  return turnLeasesByRequest.get(request);
}
