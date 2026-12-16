/**
 * The title a rename stores (PATCH /documents/:docId).
 *
 * Uploaded files (PPTX, XLSX, PDF, ...) keep their extension through a rename: "Q4 deck" against a .pptx file
 * becomes "Q4 deck.pptx". Only a REAL extension is locked. The first version took "whatever follows the last dot"
 * as the extension for every document, so a simple.doc named "Sourcing report. Needs to be 70-100 slides in…" had
 * ". Needs to be 70-100 slides in…" welded onto every later rename — the analyst could shorten the title but never
 * delete that tail (2026-10-06). A simple.doc is native: it has no file, so it has no extension to keep, and a
 * title is exactly what the person typed.
 */
const REAL_EXTENSION = /^\.[A-Za-z][A-Za-z0-9]{0,7}$/;

export function resolveRenamedTitle(
  existing: { title: string; format: string },
  requested: string
): string | null {
  const trimmed = requested.trim();
  if (!trimmed) return null;
  // A simpleslides deck is native too: its title is the deck's, never a file name with an extension.
  if (existing.format === "simpledoc" || existing.format === "simpleslides") return trimmed;

  const dot = existing.title.lastIndexOf(".");
  const originalExt = dot >= 0 ? existing.title.slice(dot) : "";
  if (!REAL_EXTENSION.test(originalExt)) return trimmed;

  // The user typed the locked extension (any case): keep their base, restore the canonical spelling.
  if (trimmed.toLowerCase().endsWith(originalExt.toLowerCase())) {
    return trimmed.slice(0, trimmed.length - originalExt.length) + originalExt;
  }
  return trimmed + originalExt;
}
