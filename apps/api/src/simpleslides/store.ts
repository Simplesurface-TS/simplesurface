/**
 * A simpleslides deck on its documents row and in storage (editing, phase 0): read it, read its kit, and save a changed
 * deck as a new version.
 *
 * Saving is copy-on-write, as an Office file's saves are (K7): every change writes a new object in the deck's versions
 * folder, the documents row points at it (version + 1), and a file_versions row records it with its reason. The copy
 * before the first change gets its own row once (a deck Moe made has none), so every state the deck was in is a version.
 * An object a version points at is never written again. The row moves only from the version the caller read
 * (`expect`): a save that lost a race to another changes nothing and says so ("stale"), so a later change (a hand edit's
 * save on pause) never writes over one it did not see.
 *
 * Words typed by hand (phase 1) save as the analyst pauses, into a working copy: each save is still a new object (no
 * object is ever written twice, so a lost race leaves nothing changed), but no version row. The editing spell's version
 * is cut once (PLAN.md 4.3): when the analyst leaves the editor (cutSpell), at check-in (the lease's own version row),
 * before any other change (saveDeck keeps the copy before), or at the next hand save after 10 minutes idle. A working
 * copy a later hand save replaced is deleted; nothing points at it.
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, desc, eq, sql } from "drizzle-orm";
import { readSimpleDeck, SIMPLESLIDES_MIME, type SimpleDeck } from "@simplesurface/shared";
import { documents, fileVersions, type FileVersionReason } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { deleteFile, getFile, putFile } from "../lib/file-store.js";
import { recordFileVersion } from "../lib/collab/leases.js";
import { changeLines } from "./change-lines.js";
import { kitPath, readKit, withChartsRedrawn, type SlideKit } from "./deck.js";
import { carryPictures } from "./pictures.js";

/** A deck's bytes as stored: no picture carries its bytes (`src` is the server's, for a viewer only; pictures.ts). */
export function deckBytes(deck: SimpleDeck): Buffer {
  if (!deck.pictures) return Buffer.from(JSON.stringify(deck));
  const pictures = Object.fromEntries(
    Object.entries(deck.pictures).map(([id, { src: _src, ...p }]) => [id, p])
  );
  return Buffer.from(JSON.stringify({ ...deck, pictures }));
}

/** A deck's bytes read as a deck, or null when they are not one. */
export function deckOf(bytes: Buffer | null): SimpleDeck | null {
  if (!bytes) return null;
  try {
    return readSimpleDeck(JSON.parse(bytes.toString("utf8")));
  } catch {
    return null;
  }
}

/** The deck stored at a path, or null when there is none or it is not a deck. */
export async function readDeckAt(storagePath: string | null): Promise<SimpleDeck | null> {
  return storagePath ? deckOf(await getFile(storagePath)) : null;
}

/** A v2 deck's kit, or null when the deck names none or the stored kit is missing or not the one named. */
export async function readDeckKit(
  workspaceId: string,
  documentId: string,
  deck: SimpleDeck
): Promise<SlideKit | null> {
  const at = deck.kit ? kitPath(workspaceId, documentId, deck.kit.sha) : null;
  if (!at || !deck.kit) return null;
  const bytes = await getFile(at);
  return bytes ? readKit(bytes, deck.kit.sha) : null;
}

/** Stored copies whose charts code found drawn as it draws them now: read again as stored (a copy is never rewritten). */
const shownAsStored = new Set<string>();
/** The few stored copies last drawn again for their charts, by storage path (a copy and its kit never change). */
const shownRedrawn = new Map<string, SimpleDeck>();
const SHOWN_KEEP = { asStored: 5_000, redrawn: 16 };

/**
 * The deck stored at a path as a reader is shown it (the app, a share, a PDF or .pptx): as stored, with its charts
 * drawn again from its kit when code now reads their values differently (deck.ts withChartsRedrawn, no model call). A
 * read never saves; null when there is no deck there. A kit that can't be read leaves the deck as stored.
 */
export async function readShownDeck(
  storagePath: string | null,
  workspaceId: string,
  documentId: string
): Promise<SimpleDeck | null> {
  const deck = await readDeckAt(storagePath);
  if (!deck || !storagePath || shownAsStored.has(storagePath)) return deck;
  const kept = shownRedrawn.get(storagePath);
  if (kept) return structuredClone(kept);
  if (!deck.kit || !deck.slides.some((s) => s.charts.length)) return deck;
  const kit = await readDeckKit(workspaceId, documentId, deck).catch(() => null);
  if (!kit) return deck;
  const shown = withChartsRedrawn(deck, kit);
  if (shown === deck) {
    if (shownAsStored.size >= SHOWN_KEEP.asStored) shownAsStored.clear();
    shownAsStored.add(storagePath);
  } else {
    if (shownRedrawn.size >= SHOWN_KEEP.redrawn)
      shownRedrawn.delete(shownRedrawn.keys().next().value!);
    shownRedrawn.set(storagePath, shown);
  }
  return shown;
}

/**
 * Where one saved copy of a deck goes: its own object in the deck's versions folder (it goes with the deck). A working
 * copy of words typed by hand is named so ("…-work.json"): it has no version row until its spell is cut.
 */
const deckCopyPath = (workspaceId: string, documentId: string, working = false) =>
  `workspaces/${workspaceId}/file-versions/${documentId}/${Date.now()}-${randomBytes(4).toString("hex")}${working ? "-work" : ""}.json`;

/** Whether a stored copy is a working copy of words typed by hand. */
const isWorkingCopy = (storagePath: string | null): boolean =>
  !!storagePath && storagePath.endsWith("-work.json");

/** An editing spell ends after this long with no hand save (PLAN.md 4.3): the next save cuts its version first. */
const SPELL_IDLE_MS = 10 * 60_000;

/** The version row on a stored copy, or null when none points at it. */
async function versionOn(tx: Database, documentId: string, storagePath: string) {
  const [had] = await tx
    .select({ n: fileVersions.n })
    .from(fileVersions)
    .where(and(eq(fileVersions.documentId, documentId), eq(fileVersions.storagePath, storagePath)))
    .orderBy(desc(fileVersions.n))
    .limit(1);
  return had ?? null;
}

/** A stored copy as a saver reads it: where it is, its size, who wrote it and when. */
type StoredCopy = {
  storagePath: string | null;
  sizeBytes: number;
  uploadedBy: string | null;
  updatedBy?: string | null;
  updatedAt?: Date | null;
};

/**
 * The copy a change starts from, kept as a version when none points at it yet: a working copy of hand edits as the
 * spell's version ("edit", code's line, by whoever typed it), anything else as it was saved ("save", by its uploader).
 * Returns the row's number, or null when it was a version already.
 */
async function keepCopy(
  tx: Database,
  input: { documentId: string; workspaceId: string; before: StoredCopy }
): Promise<number | null> {
  const b = input.before.storagePath;
  if (!b || (await versionOn(tx, input.documentId, b))) return null;
  const hand = isWorkingCopy(b);
  return recordFileVersion(tx, {
    documentId: input.documentId,
    workspaceId: input.workspaceId,
    storagePath: b,
    sizeBytes: input.before.sizeBytes,
    reason: hand ? "edit" : "save",
    userId: hand ? (input.before.updatedBy ?? input.before.uploadedBy) : input.before.uploadedBy,
    note: hand ? changeLines().edited : null,
  });
}

/** The save lost a race: the documents row is no longer at the version the caller read. */
export class StaleDeck extends Error {
  constructor() {
    super("stale");
  }
}

/**
 * A changed deck saved as a new version (see the file's head). Returns the document's new version and the version
 * row's number; throws StaleDeck when the row moved since `expect`.
 */
export async function saveDeck(
  fastify: FastifyInstance,
  input: {
    documentId: string;
    workspaceId: string;
    /** documents.version as the caller read it. */
    expect: number;
    /** The row's stored copy as the caller read it (it gets its own version row once). */
    before: StoredCopy;
    /** The deck to store, or the exact bytes of one (a restore copies a version's bytes as they are). */
    deck: SimpleDeck | Buffer;
    reason: FileVersionReason;
    /** Code's line for the change ("Slide 4 moved."), at most 200 characters. */
    note: string | null;
    userId: string;
    /** The document's new name, written with the version (a deck renamed by asking), or none. */
    title?: string;
  }
): Promise<{ version: number; n: number; earlier: number | null }> {
  const bytes = Buffer.isBuffer(input.deck) ? input.deck : deckBytes(input.deck);
  const storagePath = deckCopyPath(input.workspaceId, input.documentId);
  await putFile(storagePath, bytes, SIMPLESLIDES_MIME);
  const db = fastify.adminDb ?? fastify.db;
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const moved = await moveRow(tx, input, storagePath, bytes.length);
    if (!moved) throw new StaleDeck();
    // The copy before, once: it may already be a version (a check-in, or the change before this one).
    const kept = await keepCopy(tx, input);
    const b = input.before.storagePath;
    const earlier = kept ?? (b ? ((await versionOn(tx, input.documentId, b))?.n ?? null) : null);
    const n = await recordFileVersion(tx, {
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      storagePath,
      sizeBytes: bytes.length,
      reason: input.reason,
      userId: input.userId,
      note: input.note,
    });
    return { version: moved.version, n, earlier };
  });
}

/** The documents row moved onto a new stored copy, only from the version the caller read; null when it moved since. */
async function moveRow(
  tx: Database,
  input: { documentId: string; expect: number; userId: string; title?: string },
  storagePath: string,
  size: number
) {
  const [moved] = await tx
    .update(documents)
    .set({
      storagePath,
      sizeBytes: size,
      version: sql`${documents.version} + 1`,
      lastSaveError: null,
      updatedAt: new Date(),
      updatedBy: input.userId,
      ...(input.title ? { title: input.title } : {}),
    })
    .where(and(eq(documents.id, input.documentId), eq(documents.version, input.expect)))
    .returning({ version: documents.version });
  return moved ?? null;
}

/**
 * Words typed by hand saved into the deck's working copy (see the file's head): a new object, the row moved onto it
 * from the version read, no version row. The copy before is kept as a version first when it is not one: the deck as
 * made, a restore's, or a working copy idle past SPELL_IDLE_MS (its spell's version). A working copy replaced within
 * its spell is deleted after. Throws StaleDeck when the row moved since `expect` (the new object is deleted then).
 */
export async function saveWorkingDeck(
  fastify: FastifyInstance,
  input: {
    documentId: string;
    workspaceId: string;
    expect: number;
    before: StoredCopy;
    deck: SimpleDeck;
    userId: string;
    /** The time now (tests). */
    now?: Date;
  }
): Promise<{ version: number; n: null }> {
  const bytes = deckBytes(input.deck);
  const storagePath = deckCopyPath(input.workspaceId, input.documentId, true);
  await putFile(storagePath, bytes, SIMPLESLIDES_MIME);
  const b = input.before.storagePath;
  const idle =
    !input.before.updatedAt ||
    (input.now ?? new Date()).getTime() - input.before.updatedAt.getTime() >= SPELL_IDLE_MS;
  const db = fastify.adminDb ?? fastify.db;
  let replaced: string | null = null;
  try {
    const out = await db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      const moved = await moveRow(tx, input, storagePath, bytes.length);
      if (!moved) throw new StaleDeck();
      // Within a spell the working copy before is replaced, not kept; any other copy before is kept once.
      if (b && isWorkingCopy(b) && !idle && !(await versionOn(tx, input.documentId, b)))
        replaced = b;
      else await keepCopy(tx, input);
      return { version: moved.version, n: null };
    });
    if (replaced) await deleteFile(replaced).catch(() => undefined);
    return out;
  } catch (err) {
    await deleteFile(storagePath).catch(() => undefined);
    throw err;
  }
}

/**
 * End the editing spell: the deck's working copy of hand edits, when it has no version yet, becomes one ("edit", code's
 * line, by whoever typed it). Returns its number, or null when there was nothing to keep.
 */
export async function cutSpell(
  fastify: FastifyInstance,
  input: { documentId: string; workspaceId: string; before: StoredCopy }
): Promise<number | null> {
  if (!isWorkingCopy(input.before.storagePath)) return null;
  const db = fastify.adminDb ?? fastify.db;
  return db.transaction((raw) => keepCopy(raw as unknown as Database, input));
}

/**
 * A deck's kit (and its pictures) carried to where a copy or a move of the document reads it (kitPath is keyed by the workspace and the
 * document): duplicate, move to another workspace, a workspace cloned from a template. `deckAt` is where the deck's
 * bytes can be read (the source's: a copy's bytes are the same); a v1 deck, one with no kit, or a kit already there is left as it is. Without it the copy
 * reads, but can't be changed ("no_kit"). Returns whether a kit was written.
 */
export async function carryKit(
  from: { workspaceId: string; documentId: string },
  to: { workspaceId: string; documentId: string },
  deckAt: string | null
): Promise<boolean> {
  if (from.workspaceId === to.workspaceId && from.documentId === to.documentId) return false;
  const deck = await readDeckAt(deckAt);
  // Its pictures go with it (pictures.ts), whatever happens to the kit.
  if (deck?.pictures) await carryPictures(deck, from, to);
  if (!deck?.kit) return false;
  const src = kitPath(from.workspaceId, from.documentId, deck.kit.sha);
  const dst = kitPath(to.workspaceId, to.documentId, deck.kit.sha);
  if (!src || !dst || (await getFile(dst))) return false;
  const bytes = await getFile(src);
  if (!bytes || !readKit(bytes, deck.kit.sha)) return false;
  await putFile(dst, bytes, "application/json");
  return true;
}
