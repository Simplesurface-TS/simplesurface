/**
 * simplesheets in the web app (phase 1): every word the analyst reads about a simplesheet outside the grid itself.
 * copy:simplesheet.WEB, served by GET /documents/simplesheets/lines (the Bench's version over these defaults, which the
 * web also starts from). The versions list's own words are the deck's (copy:slides.CHANGE_LINES): one lifecycle, one
 * set of words; only what names the file's kind is the sheet's own (`restore_body`).
 */
export const SIMPLESHEET_LINES_DEFAULT = {
  // The quiet marker in the file list and above the editor.
  marker: "Simplesheet",
  marker_title:
    "A model Moe built. Moe can change it with you; every change is a version you can undo or restore.",
  // Moe's change, on its line under the answer.
  open: "Open",
  keep: "Keep",
  kept: "Kept",
  undo: "Undo",
  undone: "Undone. {{name}} is back as it was before this change.",
  undo_failed: "That didn't go through. Try again.",
  undo_held: "Someone else has it checked out, so this change can't be undone now.",
  // The versions list, where it names the file.
  restore_body:
    "The simplesheet goes back to version {{n}}. What it holds now stays in this list, so nothing is erased.",
  stale:
    "The simplesheet has changed since you opened it. Open it again to see the latest, then try once more.",
} as const;

export type SimplesheetLineId = keyof typeof SIMPLESHEET_LINES_DEFAULT;

/** GET /documents/simplesheets/lines: copy:simplesheet.WEB as the Bench has it. */
export type SimplesheetLines = Record<SimplesheetLineId, string>;
