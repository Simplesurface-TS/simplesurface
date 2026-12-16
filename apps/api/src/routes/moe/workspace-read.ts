/**
 * Moe's read tool, for the workspace's own files (moe-next/tools.ts `ReadDocument`): any file of the workspace, on any
 * turn, by its `document://<id>` address (as the briefing's FILES lists it), its id, or its exact name. The file is
 * read the way an attached file is (load-files.ts), under the same scoping: a documents row the user can see, in this
 * workspace. Anything else reads as "not found", without revealing a name. A name two files share reads the one changed
 * most recently, and says which (byName).
 */
import type { ReadDocument } from "../../moe-next/tools.js";
import { documentIdOf, documentUrl } from "../../moe-next/evidence.js";
import { loadFiles, type FileSourceDeps } from "./load-files.js";

const PREFIX = documentUrl("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkspaceDocs = {
  /** Where an id's row and content come from (dbFileSource in the route). */
  files: FileSourceDeps;
  /** The workspace's live files, for a reference by name (`updatedAt` picks among files of one name). */
  list: () => Promise<{ id: string; title: string; updatedAt?: Date | null }[]>;
};

const unquote = (s: string) => s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();

type Target = { id: string; note?: string };

/**
 * The file a name names: its exact name, case and spaces aside. Two or more files of that name: the one changed most
 * recently, with a note naming the others by address (staging 21 Nov: two decks of one name).
 */
async function byName(name: string, docs: WorkspaceDocs): Promise<Target | null> {
  const want = name.toLowerCase();
  if (!want) return null;
  const hits = (await docs.list())
    .filter((d) => d.title.trim().toLowerCase() === want)
    .sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0));
  const [hit, ...others] = hits;
  if (!hit) return null;
  if (!others.length) return { id: hit.id };
  return {
    id: hit.id,
    note:
      `${hits.length} files in this workspace are named "${hit.title.trim()}"; this is the one changed most recently ` +
      `(${documentUrl(hit.id)}). The other${others.length > 1 ? "s" : ""}: ${others.map((d) => documentUrl(d.id)).join(", ")}.`,
  };
}

/**
 * The file a reference names, or null when it is not a workspace file (a web link, a search id): the read tool then
 * reads the web as before. A `document://` address always counts as a workspace file, found or not; one that carries
 * a name rather than an id ("document://Atlas Copco …") is read by that name.
 */
async function targetOf(ref: string, docs: WorkspaceDocs): Promise<Target | null | "missing"> {
  const raw = unquote(ref.trim());
  if (raw.toLowerCase().startsWith(PREFIX)) {
    const id = documentIdOf(raw);
    if (UUID.test(id)) return { id };
    let name = raw.slice(PREFIX.length);
    try {
      name = decodeURIComponent(name);
    } catch {
      // Not an encoded name: read as written.
    }
    return (await byName(unquote(name), docs)) ?? "missing";
  }
  if (UUID.test(raw)) return { id: raw };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^[SFCI]\d+(\.\d+)?$/i.test(raw) || !raw) return null;
  return byName(raw, docs);
}

export function workspaceReader(
  docs: WorkspaceDocs,
  workspaceId: string,
  onError?: (err: unknown, documentId: string) => void,
  /**
   * Each workspace file a read call targeted (edit_file may change a DOCX Moe read this turn), and whether it read (a
   * deck's row may name a file the turn read: lib/file-jobs.ts filesRead).
   */
  onRead?: (documentId: string, read: boolean) => void
): ReadDocument {
  return async (ref) => {
    let target: Target | null | "missing";
    try {
      target = await targetOf(ref, docs);
    } catch (err) {
      onError?.(err, ref);
      target = "missing";
    }
    if (target === null) return null;
    if (target === "missing")
      return {
        documentId: null,
        name: "That file",
        reading: { ok: false, reason: "Moe couldn't find this file in this workspace." },
      };
    // A PDF is read to its last page (the reader's size cap): the model is shown a pick, `pages` reaches any of it.
    const [file] = await loadFiles([target.id], workspaceId, docs.files, onError);
    if (file?.documentId)
      onRead?.(file.documentId, file.reading.ok && file.reading.passages.length > 0);
    return {
      documentId: file?.documentId ?? null,
      name: file?.name ?? "That file",
      ...(file?.kind ? { kind: file.kind } : {}),
      ...(file?.moeWrote ? { moeWrote: file.moeWrote } : {}),
      ...(target.note ? { note: target.note } : {}),
      reading: file!.reading,
    };
  };
}
