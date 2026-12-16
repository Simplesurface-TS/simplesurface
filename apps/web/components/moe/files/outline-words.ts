/**
 * The deck outline card's words (S6), kept apart from the card so they are read and tested in one place:
 *   what stands behind a row ("4 figures · a table"), how many places it draws on, why Make slides waits, and the
 *   next-step line of a first outline. Its sign-off link sends the go alone: the card's edits are saved on it (S6).
 * The row's note and flag are the server's words (copy:slides.OUTLINE_NOTE, OUTLINE_FLAG); these are the card's own.
 */

import { OUTLINE_SIGN_OFF, STORYLINE_FROM, type DeckOutlineRow } from "@simplesurface/shared";

/**
 * The sign-off on a first outline (CEO 6 Nov): pressing it is the analyst saying go, sent as their message. What they
 * changed on the card is saved on the card as they change it (S6), so the message carries nothing else.
 */
export const SIGN_OFF = OUTLINE_SIGN_OFF;

/** Under a first outline's rows: what happens after the sign-off. */
export const NEXT_LINE =
  "Next, Moe researches each slide and brings this card back with its figures and Make slides.";

/** The label over the deck's one sentence. */
export const THESIS_LABEL = "The one sentence · the cover's subtitle";

/** The most characters of a title and of the one sentence (the server keeps the same). */
export const TITLE_CHARS = 300;

/** The most characters of the deck's reader (the server keeps the same: lib/card-kept.ts READER_CHARS). */
export const READER_CHARS = 120;

/**
 * The deck's reader on the card (walk 23 Nov, 3.5.5): "For the board · Change". The deck is planned for the reader when
 * Make slides is pressed, so a change here re-plans it before anything is made.
 */
export const READER_WORDS = {
  for: "For",
  none: "No reader named",
  change: "Change",
  name: "Name the reader",
  label: "Who reads it",
  replans: "Make slides plans the deck for this reader.",
};

/** From this many rows, Make slides shows at the top of the card too. */
export const MAKE_AT_TOP_FROM = 5;

/**
 * The most slides the full card shows, the cover included (CEO 6 Nov; 3.5.3 "up to 12 slides, every row shows"). From
 * 13 (STORYLINE_FROM, 3.5.16) the card in the chat shows the outline section by section and the whole outline opens
 * beside the chat as the storyline (storyline-pane.tsx).
 */
export const FULL_CARD_MAX = STORYLINE_FROM - 1;

/** Which card a deck of `slides` slides (its split's total: the cover, rows, openers, summary) draws in the chat. */
export function cardMode(slides: number): "full" | "summary" {
  return slides > FULL_CARD_MAX ? "summary" : "full";
}

/** 3.5.16: the sign-off a deck of 40 slides or more needs before Make starts it (its cap is the server's). */
export const CAP_SIGN_OFF = (cap: string, slides: number) =>
  `I sign off a spend cap of ${cap} for these ${slides} slides.`;

/** The storyline's words (3.5.16): the chat card's button, the pane's title and its line for a colleague. */
export const STORYLINE_WORDS = {
  open: "Open the storyline",
  title: "Storyline",
  close: "Close the storyline",
  edit: "Edit, reorder or remove slides here; ask Moe in the chat to add one or change what a slide draws on.",
  theirs: "You can see this storyline; only the analyst who asked for the deck and Moe change it.",
  replaced: "Moe changed the storyline: the newest card in the chat has it.",
  section: (name: string, from: number, to: number) =>
    from === to ? `${name} · slide ${from}` : `${name} · slides ${from}–${to}`,
  opener: "Section opener",
  summary: "Summary",
};

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What stands behind a researched row: its key figure as its source wrote it, with its unit and year ("2.0 GW (2024)"),
 * then how many figures, and a table code can chart ("a table to chart") or a table. "no figures yet" when nothing has a
 * figure. Pass 2 (item 7, 16 Nov): the kind of point a row makes ("magnitude", "structure") and "a series" were the
 * software's words, not the analyst's; the planner still reads the row's kind, the card no longer shows it. Null for a
 * row with nothing read behind it yet (a first outline, or a flagged row).
 */
export function materialLine(row: Pick<DeckOutlineRow, "material">): {
  key: { figure: string; period: string | null } | null;
  rest: string[];
} | null {
  const m = row.material;
  if (!m) return null;
  const rest: string[] = [];
  if (m.figures) rest.push(counted(m.figures, "figure", "figures"));
  if (m.series) rest.push(m.series === 1 ? "a table to chart" : `${m.series} tables to chart`);
  else if (m.tables) rest.push(m.tables === 1 ? "a table" : counted(m.tables, "table", "tables"));
  if (!m.figures && !rest.length) rest.push("no figures yet");
  const key = m.key ? { figure: m.key.written, period: m.key.period } : null;
  return { key, rest };
}

/** How many places a row draws on: answers, parts of answers, simpledoc parts and files. */
export function fromCount(from: DeckOutlineRow["from"]): number {
  return (
    (from.answers?.length ?? 0) +
    (from.answerParts?.length ?? 0) +
    (from.parts?.length ?? 0) +
    (from.files?.length ?? 0)
  );
}

/** The pointer beside a held Make slides: "waits for slide 7", "waits for slides 3 and 7". Null when none waits. */
export function heldWhy(
  rows: readonly Pick<DeckOutlineRow, "flag">[],
  /** 3.5.16: each row's page as the deck numbers it (after its section openers); absent: the cover, then a page a row. */
  pages?: readonly number[]
): string | null {
  const slides = rows.flatMap((r, i) => (r.flag ? [pages?.[i] ?? i + 2] : []));
  if (!slides.length) return null;
  if (slides.length === 1) return `waits for slide ${slides[0]}`;
  return `waits for slides ${slides.slice(0, -1).join(", ")} and ${slides[slides.length - 1]}`;
}
