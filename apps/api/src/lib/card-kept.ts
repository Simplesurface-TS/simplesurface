/**
 * A new deck's card as the analyst left it (S6: card edits are saved as they are made). Moe's rows stay on the offer as
 * he made them (`detail.outline`, which the end of a turn re-reads and re-flags by row id); the analyst's edits sit
 * beside them in `detail.kept`, written only by the card's save (lib/file-jobs.ts saveCard) under a version check. Every
 * reader that shows or uses the card puts the two together here: the card the web shows, Start, the briefing's
 * open-card block and `read offer://` (routes/moe/artefact-read.ts cardFacts), so none of them can disagree.
 */

/** The analyst's edits to a new deck's card, as saved. */
export type CardKept = {
  /** The save's version: 1 for the first save, one more for each after it. */
  v: number;
  /** The rows kept, by id, in the card's order, each with its title as left (blank: Moe's). */
  outline: { id: string; title: string }[];
  /** The deck's title as left (absent: the offer's). */
  title?: string;
  /** The one sentence as left (absent: Moe's). */
  thesis?: string;
  /** G2: the deck type as picked on the card (absent: Moe's). */
  deckType?: string;
  /** Looks (S4): the look as picked on the card (absent: Moe's, else the workspace's, the deck type's, classic). */
  look?: string;
  /**
   * Walk 23 Nov, 3.5.5: the reader as changed on the card (absent: the offer's, as the analyst or Moe named it). The
   * deck is planned for it at Start (simpleslides/plan.ts reads the reader), so changing it re-plans the deck.
   */
  reader?: string;
};

/** The most characters of a reader (the offer question's option). */
export const READER_CHARS = 120;

/** The most characters of a row's title and of the one sentence (the card's TITLE_CHARS; the Start request's). */
export const ROW_TITLE_CHARS = 300;

/** A line as kept: one line, cut to `max`; null when blank. */
export function oneLine(t: string | null | undefined, max: number): string | null {
  const one = (t ?? "").replace(/\s+/g, " ").trim();
  return one ? one.slice(0, max) : null;
}

/**
 * 3.5.6 (live 21 Nov: the line read "For Board", then "For The board"): two namings of one reader, read by code. The
 * same words once case, spacing, an opening "the"/"a"/"an" and a closing full stop are set aside ("Board", "the
 * board", "The Board."). Any other difference is another reader ("our board", "the board of SSE"), never the same one.
 */
export function sameReader(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = (t: string | null | undefined) =>
    (t ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.$/, "")
      .toLowerCase()
      .replace(/^(the|a|an) /, "");
  const ka = key(a);
  return !!ka && ka === key(b);
}

/**
 * Moe's rows as the analyst kept them: the stored rows named, by id and in the order given, each with its title as
 * left (blank: Moe's). The card can retitle, reorder and remove rows, never add one or change what a row draws on, so
 * an unknown or repeated id is dropped. Absent `kept`: the rows as stored.
 */
export function keptRows<R extends { id: string; title: string }>(
  stored: readonly R[],
  kept: readonly { id: string; title: string }[] | undefined
): R[] {
  if (!kept) return [...stored];
  const byId = new Map(stored.map((r) => [r.id, r]));
  const rows: R[] = [];
  const seen = new Set<string>();
  for (const k of kept) {
    const row = byId.get(k.id);
    if (!row || seen.has(k.id)) continue;
    seen.add(k.id);
    rows.push({ ...row, title: oneLine(k.title, ROW_TITLE_CHARS) ?? row.title });
  }
  return rows;
}

/** The storyline the analyst signed off: the first outline's rows as they kept them, and its one sentence. */
export type SignedOff = { rows: readonly { title: string }[]; thesis: string | null };

/**
 * The storyline stays as the analyst signed it off (23 Nov: research rewrote the cover's subtitle and rows 2, 4 and 7
 * unasked). The researched card's rows are the signed-off rows in order (Moe offers it again "starting from their
 * rows"), so row i keeps the title signed off for row i; a different title Moe wrote is kept beside it (`retitled`),
 * for the card to show as a suggestion only the analyst can take. The same for the one sentence, the cover's subtitle.
 * When Moe's card has another number of rows the rows can't be paired for sure, and none is touched (the card replaces
 * an edited one, and Moe is told so). Code only.
 */
export function keepSignedOff<R extends { title: string }>(
  signed: SignedOff | null,
  rows: readonly R[],
  thesis: string | null | undefined
): {
  rows: R[];
  /** Per row, Moe's own title when it differs from the one signed off; null when it is the same. */
  retitled: (string | null)[];
  thesis: string | null;
  /** Moe's one sentence when it differs from the one signed off. */
  thesisSuggested: string | null;
} {
  const moes = oneLine(thesis, ROW_TITLE_CHARS);
  const kept = signed ? oneLine(signed.thesis, ROW_TITLE_CHARS) : null;
  const sentence =
    kept && moes && kept !== moes
      ? { thesis: kept, thesisSuggested: moes }
      : { thesis: moes ?? kept, thesisSuggested: null };
  if (!signed || signed.rows.length !== rows.length)
    return { rows: [...rows], retitled: rows.map(() => null), ...sentence };
  const retitled: (string | null)[] = [];
  const out = rows.map((r, i) => {
    const theirs = oneLine(signed.rows[i]!.title, ROW_TITLE_CHARS);
    const his = oneLine(r.title, ROW_TITLE_CHARS);
    if (!theirs || !his || theirs === his) {
      retitled.push(null);
      return r;
    }
    retitled.push(his);
    return { ...r, title: theirs };
  });
  return { rows: out, retitled, ...sentence };
}

/**
 * The titles the analyst wrote themselves on a new deck's card (28 Nov, live walk S2–S6: a retyped row-3 title lost its
 * "theirs" at research, and Make rewrote it). A row is theirs when they retitled it on this card (its kept title is not
 * the stored one), or when it already came to this card as theirs (`typed`). One line each, as kept.
 */
export function analystTitles(
  stored: readonly { id: string; title: string; typed?: true }[] | undefined,
  kept: readonly { id: string; title: string }[] | undefined
): Set<string> {
  const out = new Set<string>();
  if (!stored?.length) return out;
  const byId = new Map(stored.map((r) => [r.id, r]));
  for (const r of keptRows(stored, kept)) {
    const was = byId.get(r.id);
    const title = oneLine(r.title, ROW_TITLE_CHARS);
    if (title && (r.typed || (was && oneLine(was.title, ROW_TITLE_CHARS) !== title)))
      out.add(title);
  }
  return out;
}

/**
 * A new card's rows with the analyst's own titles marked (`typed`): a row whose title is, word for word, one they wrote
 * on the card this one replaces. Row ids are by position on each card, so the mark goes by the title itself: Moe
 * carrying their words over, or code keeping them at research (keepSignedOff), keeps the mark; a row he rewrote has none.
 */
export function markTyped<R extends { title: string; typed?: true }>(
  rows: readonly R[],
  theirs: ReadonlySet<string>
): R[] {
  if (!theirs.size) return [...rows];
  return rows.map((r) => {
    const title = oneLine(r.title, ROW_TITLE_CHARS);
    return title && theirs.has(title) ? { ...r, typed: true as const } : r;
  });
}

/** The one sentence of the card a new one replaces, as the card showed it, and whether it is the analyst's. */
export type OpenThesis = {
  thesis: string | null;
  theirs: boolean;
  /** Moe's own sentence on that card, when the shown one is the analyst's (his sent again is no new suggestion). */
  moes?: string | null;
};

/**
 * A replacing card's one sentence, before research (28 Nov, walk S3: Moe's outline edit left the sentence out and the
 * card showed none). The analyst's sentence stays, a different one of Moe's shown beside it as a suggestion; a sentence
 * Moe leaves out is the open card's, not none. Otherwise Moe's.
 */
export function carriedThesis(
  open: OpenThesis | null,
  given: string | null | undefined
): { thesis: string | null; thesisSuggested: string | null; picked: boolean } {
  const moes = oneLine(given, ROW_TITLE_CHARS);
  const was = open ? oneLine(open.thesis, ROW_TITLE_CHARS) : null;
  if (was && open?.theirs) {
    const again = moes !== null && moes === oneLine(open.moes, ROW_TITLE_CHARS);
    return {
      thesis: was,
      thesisSuggested: moes && moes !== was && !again ? moes : null,
      picked: true,
    };
  }
  return { thesis: moes ?? was, thesisSuggested: null, picked: false };
}

/**
 * Whether the analyst's saved edits change anything Moe made: a row removed, moved or retitled, or the deck's title, one
 * sentence or reader changed. A save that put everything back is no change.
 */
export function cardEdited(
  stored: readonly { id: string; title: string }[],
  kept: CardKept | undefined,
  own: { title?: string | null; thesis?: string | null; reader?: string | null }
): boolean {
  if (!kept) return false;
  const rows = keptRows(stored, kept.outline);
  return (
    rows.length !== stored.length ||
    rows.some((r, i) => r.id !== stored[i]!.id || r.title !== stored[i]!.title) ||
    (kept.title !== undefined && kept.title !== (own.title ?? undefined)) ||
    (kept.thesis !== undefined && kept.thesis !== (own.thesis ?? undefined)) ||
    (kept.reader !== undefined && kept.reader !== (own.reader ?? undefined))
  );
}
