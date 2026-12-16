/**
 * Decks asked apart (walk 26 Nov, defect 8): one chat, two decks. The analyst asked for a heat-pump deck, then, while
 * Moe was still answering, for a battery-storage deck; the second card replaced the first (C4b: every earlier open deck
 * card of the chat became `replaced`, and a replaced card draws nothing) and took its deck type with it ("keeps its
 * deck type as Board paper"). Each ask must keep its own card.
 *
 * A deck's cards form a line: the first card, then each card that follows it (the researched card after sign-off, a
 * correction). A card of a line replaces only the open cards of the same line and carries only their deck type, reader,
 * look and signed-off titles. A deck asked apart from the chat's open deck card starts a line of its own
 * (`detail.deckLine`, its first card's id); every card before such a deck stays the line it was (stamped with its own
 * id then, so the chat keeps drawing it: FileOffer.apart). A chat that never asked a deck apart has one line (no
 * `deckLine` anywhere), and every card behaves exactly as before.
 *
 * Which line a new deck card joins, read by code:
 *   - Moe says the deck is another one (make_file `another`): a line of its own. Only Moe's word makes a deck apart:
 *     what a new outline says is never read for it, so a correction ("no, make it about X instead"), whose outline
 *     shares nothing with the card it corrects, still replaces that card.
 *   - Else the line of the open card it follows: in a chat with one line, the newest open card, exactly as before; with
 *     decks asked apart, the open card it matches best (subject words of the titles, slide titles the same), the newest
 *     on a tie.
 * A change card (an `edit` of a deck already made) is not a new deck: it follows the newest open card, as before, and
 * in a chat with decks asked apart it replaces only earlier open change cards, never another deck's outline card.
 *
 * Pure: code only, no store, no model.
 */
import type { FileHints } from "../document-agents/types.js";

/** The parts of a stored offer the line is read from. */
export type LineCard = {
  id: string;
  detail: {
    deckLine?: string;
    title?: string;
    kept?: { title?: string; outline?: readonly { title?: string }[] } | null;
    outline?: readonly { title: string }[];
    hints?: FileHints;
  };
};

/** The chat's first line: cards stored before any deck was asked apart carry no `deckLine`. */
export const FIRST_LINE = "";

export const lineOf = (o: Pick<LineCard, "detail">): string => o.detail.deckLine ?? FIRST_LINE;

/** Short words that say nothing about a deck's subject. */
const FILLER = new Set([
  "about",
  "after",
  "against",
  "also",
  "deck",
  "decks",
  "from",
  "into",
  "over",
  "slide",
  "slides",
  "their",
  "there",
  "these",
  "this",
  "that",
  "those",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "your",
]);

/** The words of a title that name its subject (lower case, four letters or more, a plural's "s" dropped). */
export function subjectWords(title: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const w of (title ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 4 || FILLER.has(w)) continue;
    out.add(w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  }
  return out;
}

const shared = (a: Set<string>, b: Set<string>): number => [...a].filter((w) => b.has(w)).length;

const rowKey = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/** The title a card shows (the analyst's on the card, else Moe's, else the card's own). */
const cardTitle = (o: LineCard): string | undefined =>
  o.detail.kept?.title ?? o.detail.hints?.title ?? o.detail.title;

/** The slide titles a card shows: the analyst's kept rows, else Moe's. */
const cardRows = (o: LineCard): string[] =>
  [...(o.detail.outline ?? []), ...(o.detail.kept?.outline ?? [])]
    .map((r) => r.title ?? "")
    .filter(Boolean);

/**
 * How much a new card shares with an open one: subject words of the two titles, plus slide titles the same. Null when
 * the two can't be told apart by what they say (a title missing and no slide title the same): such a card is taken as
 * the same deck.
 */
export function overlap(open: LineCard, hints: FileHints): number | null {
  const rows = new Set(cardRows(open).map(rowKey));
  const sameRows = (hints.outline ?? []).filter((r) => rows.has(rowKey(r.title))).length;
  const a = subjectWords(cardTitle(open));
  const b = subjectWords(hints.title);
  if (!a.size || !b.size) return sameRows ? sameRows : null;
  return shared(a, b) + sameRows;
}

/** Where a new deck card sits among the chat's open deck cards (newest first). */
export type LinePlace = {
  /** The open card it follows, whose deck type, reader, look and signed-off titles it carries; none for a deck apart. */
  follows?: LineCard;
  /** A deck asked apart: a line of its own, and nothing taken from any open card. */
  apart: boolean;
};

/** Which line a new deck card joins (see the head of this file). `open`: the chat's open deck cards, newest first. */
export function linePlace<T extends LineCard>(
  open: readonly T[],
  hints: FileHints | undefined
): LinePlace & { follows?: T } {
  const newest = open[0];
  // A change card, or a card with no hints: as before.
  if (!hints || hints.edit) return newest ? { follows: newest, apart: false } : { apart: false };
  if (hints.another) return { apart: true };
  // One line in the chat: the newest open card, exactly as before.
  if (new Set(open.map(lineOf)).size <= 1)
    return newest ? { follows: newest, apart: false } : { apart: false };
  // Decks asked apart: the open deck card it matches best (a card that can't be told apart counts as a match).
  const decks = open.filter((o) => !o.detail.hints?.edit && o.detail.outline?.length);
  let best: { o: T; n: number } | null = null;
  for (const s of decks.map((o) => ({ o, n: overlap(o, hints) }))) {
    const n = s.n === null ? 0.5 : s.n;
    if (n > 0 && (!best || n > best.n)) best = { o: s.o, n };
  }
  const follows = best?.o ?? newest;
  return follows ? { follows, apart: false } : { apart: false };
}

/**
 * The open cards a newly stored card leaves open (`replaceOpenOffers`' keep list), and the line it is stored on.
 *   - A deck apart: every open card stays; its line is its own id.
 *   - A chat with one line: none stays (as before).
 *   - Decks asked apart: the cards of other lines stay; a change card leaves every new-deck card open.
 */
export function lineKeep(
  open: readonly LineCard[],
  place: LinePlace,
  newId: string,
  isEdit: boolean
): { line: string; keep: string[] } {
  if (place.apart) return { line: newId, keep: open.map((o) => o.id) };
  const line = place.follows ? lineOf(place.follows) : FIRST_LINE;
  // One line in the chat: every earlier open card is replaced, as before.
  if (new Set([...open.map(lineOf), line]).size <= 1) return { line, keep: [] };
  const keep = open
    .filter((o) => (isEdit ? !o.detail.hints?.edit : lineOf(o) !== line))
    .map((o) => o.id);
  return { line, keep };
}
