/**
 * One turn, one filed line (wave 1, point 65). A turn can file more than once (Moe's put_in_report three times, a
 * contents list of twelve parts). The chat keeps the latest filing as `FilingState.filing` and the turn's earlier ones
 * in `earlier`; the line is written from the whole set, and Undo takes back every filing of the turn.
 * Pure functions: the wording, the grouping and the undo-all loop live here so they can be tested on their own.
 */
import { fillReceipt, RECEIPT_FILED, type Filing, type FilingEntry } from "@simplesurface/shared";

/** The filed line's words (H5: the turn's receipt, copy:receipt.FILED). */
export type FiledWords = typeof RECEIPT_FILED;
import type { FilingState } from "./types";

type Filed = Extract<FilingState, { kind: "filed" }>;

/** Every filing of the turn, oldest first. */
export function turnFilings(state: Filed): Filing[] {
  return [...(state.earlier ?? []), state.filing];
}

/** The filings of the turn that put something in the report. */
function writing(filings: Filing[]): Filing[] {
  return filings.filter((f) => f.entries.length > 0);
}

/**
 * Moe's change to a simplesheet (edit_simplesheet): a filing with its line and no entries, since nothing went into the
 * report. It has its own line under the answer, with Keep and Undo (sheet-change.tsx); the report's line, its Undo and
 * "taken back" never count it.
 */
export function isSheetChange(f: Filing): boolean {
  return f.entries.length === 0 && Boolean(f.line);
}

/** The turn's changes to simplesheets, oldest first. */
export function turnSheetChanges(state: Filed): Filing[] {
  return turnFilings(state).filter(isSheetChange);
}

/** The turn without its simplesheet changes (what the report's line is written from); null when that is all it had. */
export function withoutSheetChanges(state: Filed): Filed | null {
  const rest = turnFilings(state).filter((f) => !isSheetChange(f));
  if (rest.length === 0) return null;
  const { earlier: _drop, ...base } = state;
  void _drop;
  return { ...base, ...withFilings(state, rest) };
}

/** A later filing of the same turn joins the line instead of replacing it. A filing seen again (same id) replaces itself. */
export function mergeIntoTurn(
  existing: FilingState | undefined,
  incoming: FilingState,
  opts: { dropUndone?: boolean } = {}
): FilingState {
  if (existing?.kind !== "filed" || incoming.kind !== "filed") return incoming;
  // Only an earlier filing that put something in the report, or changed a simplesheet, joins the line; one that only
  // carried a question, a note or next questions is replaced by the newer filing, as before.
  const earlier = [...turnFilings(existing), ...(incoming.earlier ?? [])].filter(
    (f) =>
      (f.entries.length > 0 || isSheetChange(f)) &&
      f.id !== incoming.filing.id &&
      !(opts.dropUndone && f.undone)
  );
  const { earlier: _drop, ...rest } = incoming;
  void _drop;
  // With nothing before it that stays, the newer filing is the state; else the line keeps the key it had.
  return {
    ...rest,
    key: earlier.length > 0 ? existing.key : incoming.key,
    ...(earlier.length > 0 ? { earlier } : {}),
  };
}

/** Everything the turn put in the report is out of it. Without entries to go by, the latest filing's flag decides. */
export function turnTakenBack(state: Filed): boolean {
  const all = turnFilings(state);
  const wrote = writing(all);
  return wrote.length > 0
    ? wrote.every((f) => f.undone)
    : !isSheetChange(state.filing) && state.filing.undone;
}

/** Some of the turn was taken back and some was not. */
export function turnPartlyTakenBack(state: Filed): boolean {
  const wrote = writing(turnFilings(state));
  return wrote.some((f) => f.undone) && wrote.some((f) => !f.undone);
}

/** The entries of the turn's filings that are still in the report. */
export function turnLiveEntries(state: Filed): FilingEntry[] {
  return writing(turnFilings(state))
    .filter((f) => !f.undone)
    .flatMap((f) => f.entries);
}

/** The turn put something in the report that is still there. */
export function turnHasLiveEntries(state: Filed): boolean {
  return turnLiveEntries(state).length > 0;
}

/**
 * The report was filled by the chat's filings and every one has been taken back: what an offer of a file "of the
 * report" would be made from is gone. False when no filing ever put anything in, or any of it is still there.
 */
export function threadReportEmptied(states: ReadonlyArray<FilingState | undefined>): boolean {
  let putIn = false;
  for (const s of states) {
    if (s?.kind !== "filed") continue;
    if (turnHasLiveEntries(s) || turnPartlyTakenBack(s)) return false;
    if (writing(turnFilings(s)).length > 0) putIn = true;
  }
  return putIn;
}

/** Part names read without their number: "1 · Market size" and "2. Players" read "Market size" and "Players". */
export function partName(where: string): string {
  const bare = where.replace(/^\s*\d+\s*(?:[.·:)]|[-–—])\s*/, "").trim();
  return bare || where.trim();
}

/** Up to three names, then "and N more" (the receipt's words). */
export function namesSentence(names: string[], max = 3, words: FiledWords = RECEIPT_FILED): string {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return rest > 0
    ? fillReceipt(words.and_more, { names: shown.join(", "), count: String(rest) })
    : shown.join(", ");
}

function distinctNames(entries: FilingEntry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    if (seen.has(e.where)) continue;
    seen.add(e.where);
    out.push(partName(e.where));
  }
  return out;
}

/** What the filed line says: one new part keeps its own wording; several are counted and named. */
export type FiledSummary =
  | { kind: "single"; entry: FilingEntry; show: { filing: Filing; sid: string | null } }
  | { kind: "several"; count: number; text: string; show: { filing: Filing; sid: string | null } };

/** The line for the parts of the turn still in the report; null when there are none. */
export function filedSummary(state: Filed, words: FiledWords = RECEIPT_FILED): FiledSummary | null {
  const live = writing(turnFilings(state)).filter((f) => !f.undone);
  const first = live[0];
  if (!first) return null;
  const show = { filing: first, sid: first.entries[0]!.sid };
  // An edit of the simpledoc (Moe's edit_simpledoc) carries its own line ("Rewrote 2 paragraphs in part 2 · …").
  const editLines = live.flatMap((f) => (f.line ? [f.line] : []));
  const entries = live.filter((f) => !f.line).flatMap((f) => f.entries);
  if (entries.length === 0)
    return editLines.length
      ? { kind: "several", count: editLines.length, text: editLines.join("; "), show }
      : null;
  const names = distinctNames(entries);
  if (names.length === 1 && !editLines.length) return { kind: "single", entry: entries[0]!, show };
  return {
    kind: "several",
    count: names.length + editLines.length,
    text: [
      names.length === 1
        ? addedLine(entries[0]!, words)
        : fillReceipt(words.several, {
            count: String(names.length),
            names: namesSentence(names, 3, words),
          }),
      ...editLines,
    ].join("; "),
    show,
  };
}

/**
 * "Added <what> to <part>", or "Added to <part>" when there is nothing to say of what (the receipt's words). The part
 * is named by its title, as the line for several parts names them (staging 12 Nov: "… to 1 · Compressor Technique"
 * read as a stray "1").
 */
export function addedLine(e: FilingEntry, words: FiledWords = RECEIPT_FILED): string {
  const what = addedWhat(e);
  const where = partName(e.where);
  return what ? fillReceipt(words.added, { what, where }) : fillReceipt(words.added_to, { where });
}

/** What a filing added, for "Added <what> to <part>"; empty when there is nothing to say or it only repeats the part's name. */
export function addedWhat(e: Pick<FilingEntry, "what" | "where" | "empty">): string {
  const what = e.what.trim();
  if (!what || e.empty) return "";
  const same = (a: string) => a.toLowerCase().replace(/\s+/g, " ").trim();
  return same(what) === same(partName(e.where)) ? "" : what;
}

/** Tunable wording (content store): the words of a turn's line when part of it was taken back on purpose. */
export const TAKEN_BACK_WORDS = {
  line: (items: string) => `Taken back: ${items}.`,
  added: (what: string, part: string) => `${what} in ${part}`,
  changeTo: (part: string) => `a change to ${part}`,
};

/**
 * What of a turn that is partly in the report was taken back, said once: "Taken back: the cost table in What it
 * costs." A part the turn still has something in is never named bare (it is not gone), so an addition to it reads as
 * what was added, else "a change to <part>". Empty when nothing of the turn was taken back.
 */
export function takenBackLine(state: Filed): string {
  const wrote = writing(turnFilings(state));
  const live = new Set(
    wrote
      .filter((f) => !f.undone)
      .flatMap((f) => f.entries)
      .map((e) => partName(e.where))
  );
  const said = new Set<string>();
  const items: string[] = [];
  for (const e of wrote.filter((f) => f.undone).flatMap((f) => f.entries)) {
    const name = partName(e.where);
    const what = addedWhat(e);
    const item = what
      ? TAKEN_BACK_WORDS.added(what, name)
      : live.has(name)
        ? TAKEN_BACK_WORDS.changeTo(name)
        : name;
    if (said.has(item)) continue;
    said.add(item);
    items.push(item);
  }
  return items.length ? TAKEN_BACK_WORDS.line(namesSentence(items)) : "";
}

/**
 * "Taken back: A, B. Could not take back: C." — said right after an Undo of the turn went through for part of it and
 * failed for the rest (the chat holds the reason as the line's notice). A turn that is simply partly in the report (a
 * change taken back on its own, from a roll back's strip) is not a failed Undo: see `takenBackLine`.
 */
export function partialUndoLine(state: Filed): string {
  const wrote = writing(turnFilings(state));
  const gone = distinctNames(wrote.filter((f) => f.undone).flatMap((f) => f.entries));
  const kept = distinctNames(wrote.filter((f) => !f.undone).flatMap((f) => f.entries));
  return `Taken back: ${namesSentence(gone)}. Could not take back: ${namesSentence(kept)}.`;
}

export type UndoOne = (
  filing: Filing
) => Promise<{ ok: true; filing: Filing } | { ok: false; reason: string }>;

/**
 * Takes back every filing of the turn that is still in the report, newest first, one call each, and goes on past one
 * that cannot be taken back. Returns the filings as they now stand and the reason of the last one that failed.
 */
export async function undoTurn(
  state: Filed,
  undoOne: UndoOne,
  describe: (err: unknown) => string
): Promise<{ filings: Filing[]; reason: string | undefined }> {
  const now = new Map<string, Filing>();
  let reason: string | undefined;
  const todo = writing(turnFilings(state)).filter((f) => !f.undone);
  for (const f of [...todo].reverse()) {
    try {
      const r = await undoOne(f);
      if (r.ok) now.set(f.id, r.filing);
      else reason = r.reason;
    } catch (err) {
      reason = describe(err);
    }
  }
  return { filings: turnFilings(state).map((f) => now.get(f.id) ?? f), reason };
}

/** The state with the filings as `undoTurn` left them (the latest one is `filing`, the rest `earlier`). */
export function withFilings(state: Filed, filings: Filing[]): Pick<Filed, "filing" | "earlier"> {
  const latest = filings[filings.length - 1]!;
  const earlier = filings.slice(0, -1);
  return { filing: latest, ...(earlier.length > 0 ? { earlier } : {}) };
}
