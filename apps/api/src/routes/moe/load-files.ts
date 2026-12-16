/**
 * Wave 1 — the files a Moe turn was given (attached with the paperclip, @-mentioned, or the document the analyst
 * asked about), each read by its reader into passages Moe can quote. A file that can't be read comes back with a
 * plain reason, so Moe can tell the user instead of guessing.
 *
 * Scoping: a file is read only when its documents row is visible to the user under RLS AND belongs to the run's
 * workspace (the same scoping as the read_document / read_pdf tools). Anything else reads as "not found", without
 * revealing its name.
 */
import {
  fileKind,
  readerFor,
  readSimpleDoc,
  type FileReading,
} from "../../moe-next/readers/index.js";

/**
 * One file handed to the turn: the name the user knows it by, and what its reader made of it. `kind`: what it is
 * ("simpledoc", "xlsx", "pdf" …), so a check that reads Moe's sources by title knows a simpledoc from a workbook.
 */
export type AttachedFile = {
  name: string;
  reading: FileReading;
  documentId?: string;
  kind?: string;
  /** A simpledoc: the text of the blocks Moe wrote and the analyst has not changed (filing/authorship.ts). */
  moeWrote?: string[];
};

export type FileRow = {
  id: string;
  workspaceId: string;
  title: string;
  format: string;
  mimeType: string;
  storagePath: string | null;
};

/** Where loadFiles gets rows and contents from. The route uses `dbFileSource` (file-source-db.ts); tests pass
 *  their own. Kept apart so this module loads without the database layer. */
export interface FileSourceDeps {
  /** The live documents rows among `ids` that the user can see. */
  findDocuments: (ids: string[]) => Promise<FileRow[]>;
  /** A simple.doc's content as markdown; null when it has none. */
  simpleDocMarkdown: (documentId: string) => Promise<string | null>;
  /** A simple.doc's blocks Moe wrote, as text (filing/authorship.ts moeWrote); none when not known. */
  simpleDocMoeText?: (documentId: string) => Promise<string[]>;
  /** A stored file's bytes; null when they are not stored. */
  readBytes: (storagePath: string) => Promise<Uint8Array | null>;
}

const NOT_FOUND = "Moe couldn't find this file in this workspace.";

const fail = (name: string, reason: string): AttachedFile => ({
  name,
  reading: { ok: false, reason },
});

async function readOne(
  row: FileRow,
  deps: FileSourceDeps,
  onError?: (err: unknown, documentId: string) => void,
  maxPassages?: number
): Promise<AttachedFile> {
  const name = row.title || "Untitled";
  const kind = fileKind(row.format, row.mimeType, name);
  if (!kind) return fail(name, "Moe can't read this kind of file yet.");
  try {
    if (kind === "simpledoc") {
      const markdown = await deps.simpleDocMarkdown(row.id);
      if (!markdown?.trim()) return fail(name, "This simpledoc is empty.");
      const moeWrote = (await deps.simpleDocMoeText?.(row.id)) ?? [];
      return {
        name,
        documentId: row.id,
        kind,
        reading: await readSimpleDoc(markdown, name),
        ...(moeWrote.length ? { moeWrote } : {}),
      };
    }
    if (!row.storagePath) return fail(name, "This file has no content yet.");
    const bytes = await deps.readBytes(row.storagePath);
    if (!bytes) return fail(name, "The file's contents could not be found in storage.");
    return {
      name,
      documentId: row.id,
      kind,
      reading: await readerFor(kind)({
        name,
        mimeType: row.mimeType,
        bytes,
        ...(maxPassages ? { maxPassages } : {}),
      }),
    };
  } catch (err) {
    // Readers never throw on a bad file; this is storage or an unexpected bug. Logged, and said plainly.
    onError?.(err, row.id);
    return fail(name, "Moe couldn't open this file.");
  }
}

/** Reads each file, in the order given, in parallel. Ids are expected deduped. */
export async function loadFiles(
  ids: string[],
  workspaceId: string,
  deps: FileSourceDeps,
  onError?: (err: unknown, documentId: string) => void,
  /** Read up to this many passages of a PDF instead of reading it whole (the reader's size cap applies). */
  maxPassages?: number
): Promise<AttachedFile[]> {
  if (!ids.length) return [];
  let rows: FileRow[];
  try {
    rows = await deps.findDocuments(ids);
  } catch (err) {
    onError?.(err, ids.join(","));
    return ids.map(() => fail("An attached file", "Moe couldn't open this file."));
  }
  const byId = new Map(rows.filter((r) => r.workspaceId === workspaceId).map((r) => [r.id, r]));
  return Promise.all(
    ids.map((id) => {
      const row = byId.get(id);
      return row
        ? readOne(row, deps, onError, maxPassages)
        : Promise.resolve(fail("An attached file", NOT_FOUND));
    })
  );
}
