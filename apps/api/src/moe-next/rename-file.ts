/**
 * Moe's `rename_file` tool (3.5.11 Name the deck): "call this deck Q3 outlook – Europe" renames the file now, with the
 * analyst's exact words, the way the files list's Rename does (lib/documents/rename.ts: the same title, the same holds,
 * a deck's cover and markers drawn in the new name). No card and no charge: a name costs nothing and is changed back
 * the same way.
 *
 * Moe hears back the name as saved, never as asked, and reads it back in the reply; the page hears the same name (the
 * call's frame), so the files list and the tab show it at once.
 *
 * The chat shell binds the tool to its workspace (routes/moe/orchestrator.ts); this module holds the spec, what the
 * arguments ask for and the words Moe hears back. Spec and words are bench content (prompt:rename-file.*).
 */
import type { ToolSpec } from "./llm.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineTable, derive, fill } from "../moe-content/store.js";
import type { RenameOutcome } from "../lib/documents/rename.js";

export const RENAME_CALL = "rename_file";

export const RENAME_FILE_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: RENAME_CALL,
    description:
      "Rename a file in the analyst's workspace (a deck, a simpledoc, any file) when they ask to name or rename it " +
      '("call this deck …", "rename it to …"). It is renamed at once; nothing to start or pay. Give the new name in ' +
      "the analyst's exact words, as written: same spelling, capitals and punctuation, without quotes around it and " +
      "without adding the file's kind. A deck's cover and every slide's footer take the new name too. Then say the " +
      "name the result gives back, word for word. It changes the name only, never what a file holds.",
    parameters: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description:
            'The file\'s address, e.g. "document://<id>", from FILES in the briefing (the open file when they say "this").',
        },
        name: {
          type: "string",
          description: "The new name, exactly as the analyst wrote it.",
        },
      },
      required: ["file", "name"],
    },
  },
};

/** The tool's words (prompt:rename-file.SPEC), by path (spec-text.ts); its schema stays code. */
const SPEC_KEY = "prompt:rename-file.SPEC";
const specWords = defineTable(SPEC_KEY, specTexts(RENAME_FILE_SPEC));
/** The spec as the turn's content scope words it. */
export const renameFileSpec = (): ToolSpec =>
  derive("rename-file.SPEC", [SPEC_KEY], () => withSpecTexts(RENAME_FILE_SPEC, specWords()));

/** What Moe hears back (prompt:rename-file.RESULTS). Nothing here is shown to the analyst. */
const RENAME_FILE_RESULTS = {
  renamed:
    "Renamed. The file is now called “{{name}}”. Tell the analyst it is renamed and give this name back word for word.",
  same: "The file is already called “{{name}}”. Nothing was changed; tell the analyst.",
  no_file:
    "There is no file at {{file}} in this workspace. Nothing was renamed. Use the address from FILES in the briefing.",
  no_name: "No new name was given. Nothing was renamed. Ask the analyst what to call it.",
  view_only:
    "Nothing was renamed: the analyst can view this workspace but not change its files. Tell them.",
  moe_changing:
    "Nothing was renamed: {{name}} is being changed right now. Tell the analyst to rename it once that change is done.",
  checked_out:
    "Nothing was renamed: someone else is editing {{name}} right now. Tell the analyst to try again when they are done.",
};
const resultWords = defineTable("prompt:rename-file.RESULTS", RENAME_FILE_RESULTS);

/** What the tool needs from its shell (the chat binds these to the workspace). */
export type RenameFileDeps = {
  /** A file of this workspace by its document:// address, id or exact name; null when there is none. */
  find: (ref: string) => Promise<{ documentId: string; name: string; format: string } | null>;
  /** Renames it as asked (lib/documents/rename.ts renameInWorkspace). */
  rename: (documentId: string, name: string) => Promise<RenameOutcome>;
  /** The file was renamed: the page hears its name as saved. */
  renamed?: (r: { documentId: string; title: string; format: string }) => void | Promise<void>;
};

export type RenameFileResult = {
  text: string;
  /** Set when the file was renamed: its name as saved. */
  renamed?: { documentId: string; title: string; format: string };
};
export type RenameFile = (args: Record<string, unknown>) => Promise<RenameFileResult>;

/**
 * The name as the analyst wrote it: one line, spaces made one, trimmed, and one pair of quotes around the whole name
 * dropped (Moe quoting it is not part of the name). Nothing else changes: capitals, punctuation and dashes stay.
 */
export function askedName(raw: unknown): string {
  let name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  const pairs: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’", "«": "»" };
  const close = pairs[name[0] ?? ""];
  if (close && name.length > 2 && name.endsWith(close)) name = name.slice(1, -1).trim();
  return name;
}

export function renameFileTool(deps: RenameFileDeps): RenameFile {
  return async (args) => {
    const w = resultWords();
    const ref = typeof args.file === "string" ? args.file.trim() : "";
    const name = askedName(args.name);
    if (!name) return { text: w.no_name };
    const file = ref ? await deps.find(ref) : null;
    if (!file) return { text: fill(w.no_file, { file: ref || "(none given)" }) };
    if (file.name === name) return { text: fill(w.same, { name }) };
    const out = await deps.rename(file.documentId, name);
    if (!out.ok) {
      if (out.why === "empty") return { text: w.no_name };
      if (out.why === "not_found") return { text: fill(w.no_file, { file: ref }) };
      return { text: fill(w[out.why], { name: file.name }) };
    }
    const renamed = { documentId: out.documentId, title: out.title, format: out.format };
    await deps.renamed?.(renamed);
    return { text: fill(w.renamed, { name: out.title }), renamed };
  };
}
