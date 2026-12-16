/**
 * Moe inside the OnlyOffice editor, on the page's side. "Ask Moe" in the DOCX editor's right-click menu or toolbar
 * reaches the page as a bridge message (plugin `askMoe`); the page reads the selection through the bridge
 * (`readSelection`) and puts it in Moe's message box as a quote card that names the file. Nothing is sent: the analyst
 * writes the ask and presses Send. The quote carries the paragraphs the selection sits in, whole, so Moe can rewrite
 * one and the editor can find it again.
 */
import { cutQuote, moeQuotePlaceSchema } from "@simplesurface/shared";
import type { PendingMoeQuote } from "./workspace-store";

/** What the bridge's readSelection gives back. */
export type EditorSelection = {
  /** The selected words ("" when only the cursor is in a paragraph). */
  text: string;
  /** Each paragraph the selection touches, whole, with its place among the file's paragraphs. */
  paragraphs: { index: number; text: string; rich?: string[] }[];
  /** How many paragraphs the file has. */
  count: number;
};

function isSelection(v: unknown): v is EditorSelection {
  const o = v as Partial<EditorSelection> | null;
  return !!o && typeof o.text === "string" && Array.isArray(o.paragraphs);
}

/**
 * The quote for Moe's message box: the selected words (or, with only a cursor, its paragraph) and where they sit.
 * Null when there is nothing to quote. Paragraphs past the place's caps are left out, as the server would.
 */
export function selectionQuote(
  sel: unknown,
  file: { documentId: string; name: string }
): PendingMoeQuote | null {
  if (!isSelection(sel)) return null;
  const words = sel.text.trim() || sel.paragraphs.map((p) => p.text).join("\n");
  if (!words.trim()) return null;
  const place = moeQuotePlaceSchema.safeParse({
    documentId: file.documentId,
    kind: "docx",
    name: file.name,
    paragraphs: sel.paragraphs.filter((p) => p.text.trim()),
  });
  return { text: cutQuote(words), ...(place.success ? { place: place.data } : {}) };
}

/**
 * One of Moe's edits to a DOCX paragraph, as the bridge's editParagraphs takes it. `before` is the paragraph as Moe
 * read it (the editor finds it by that text; `index` only tells identical paragraphs apart). `text` is the new words;
 * blank lines start more paragraphs in the same style.
 */
export type EditorParagraphOp =
  | { op: "replace" | "insert_after"; before: string; text: string; index?: number }
  | { op: "delete"; before: string; index?: number };

/**
 * What editParagraphs did. Not applied: nothing was written, and `refused` says which ops and why ("changed": the
 * paragraph is no longer as Moe read it; "ambiguous": it appears twice; "twice": two ops on one paragraph; "empty",
 * "no_before", "bad_op"; "rich": a replace of a paragraph that also holds a picture, a link, a footnote mark, a field or
 * a comment, which the rewrite would drop, named in `kinds`). Applied: every op ran in one command (one Ctrl+Z), and each result says what the paragraph
 * reads now, read back from the editor (`done` false: it does not read as Moe wrote it).
 */
export type EditorEditResult =
  | { applied: false; refused: { n: number; why: string; kinds?: string[] }[] }
  | {
      applied: true;
      results: { n: number; op: string; done: boolean; before: string; after?: string }[];
    };
