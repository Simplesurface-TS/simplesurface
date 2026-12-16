/**
 * The figure check's note, in one place (#trim, fix 5). The figure check (./figure-check.ts) writes one note into the
 * simpledoc, after the whole figure: "(estimate)", after a figure Moe marked approximate, or a range, that no cited
 * source holds (Moe's own estimate, not a sourced figure). A figure that fails the source check is left out, never
 * marked (CEO, 22 Oct).
 *
 * The pattern still reads the marks the check used to write ("(no source)", "(source not read)", "(to check: …)"), so a
 * simpledoc filed before 22 Oct, or one an analyst typed, never carries them into a file, a card or a second check. The
 * note belongs in the simpledoc and the chat, never in a file that goes to a client. No imports, so the figure check,
 * the card headline and the file writers can all read the pattern from here.
 */

export const MOE_ESTIMATE = "(estimate)";

/** What each note says inside its brackets, as a pattern: today's, and the ones older simpledocs may carry. */
const NOTE =
  "no source|estimate|source not read|Moe['’]s estimate|from a search result; page not opened|to check(?::[^)\\n]*)?";

/** A note this module names, with the spaces before it (a second pass, or a headline, can leave it alone). */
export const FLAG_RE = new RegExp(`\\s*\\((?:${NOTE})\\)`, "g");

/** One note on one line, with the spaces either side of it (never across a line break). */
const NOTE_ON_LINE = new RegExp(`[ \\t]*\\((?:${NOTE})\\)[ \\t]*`, "g");

/** What closes a sentence, a clause or a bracket: the note goes with no space before it. */
const CLOSER = /[.,;:!?)\]”’"'*_]/;

export type StrippedNotes = {
  /** The text without the notes, its spacing and punctuation as if they had never been written. */
  markdown: string;
  /** How many notes were taken out. */
  notes: number;
};

/**
 * Takes the figure check's notes out of simpledoc text for a file. "$5m (estimate)." reads "$5m."; a note inside a
 * table cell leaves the cell; a line that was only a note becomes empty (a reader drops the empty paragraph).
 */
export function stripCheckNotes(markdown: string): StrippedNotes {
  let notes = 0;
  const out = markdown.replace(NOTE_ON_LINE, (match: string, at: number, text: string) => {
    notes++;
    const before = at > 0 ? text[at - 1]! : "\n";
    const after = text[at + match.length] ?? "\n";
    // At the start or end of a line, or right before a stop: nothing in its place.
    if (before === "\n" || after === "\n" || CLOSER.test(after)) return "";
    // Between two words, or before a table's cell bar: one space.
    return " ";
  });
  return { markdown: out, notes };
}
