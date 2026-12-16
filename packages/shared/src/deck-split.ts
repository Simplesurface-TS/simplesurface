/**
 * 3.5.16: a long deck's split. A deck is the cover, its content slides (the outline's rows, held to the ceiling less the
 * cover), and, when the outline is grouped into sections and is long (LONG_DECK_FROM) or the analyst asked for sections,
 * a section opener before each
 * section and a summary at the end. The ceiling (setting:slides.max_slides, 40) counts all of them, and an opener never
 * displaces a content slide asked for: the summary and the openers are only added in the room the rows leave. The
 * summary comes first (one slide); the openers are all or none (a deck with openers before some sections and not others
 * reads as broken).
 *
 * The one rule behind the card's count ("40 with the cover, 5 section openers and a summary"), the offer's estimate and
 * its sign-off cap, and the maker's pages (apps/api simpleslides/long-deck.ts), so the three never disagree.
 */

/**
 * From this many slides (the cover included) a deck's card in the chat shows its outline section by section, and the
 * whole outline opens beside the chat as a storyline that only the analyst and Moe edit (3.5.16).
 */
export const STORYLINE_FROM = 13;

/**
 * A deck gets its section openers and summary only from this many slides as agreed, its rows plus the cover, before
 * any page code adds, or when the analyst asked for sections (make_file `sections`, FileOffer.sectionsAsked; CTO, 5
 * Dec). Walk 5 Dec: a 10-slide Board paper in four sections came out 16. A shorter deck reads in one sitting: an opener
 * there is a thin contents list of two or three slides and the summary repeats the deck's own last point, so the rows
 * the analyst agreed are the deck. The test set's sectioned decks are 22 and 24 slides; its others 6 to 12.
 */
export const LONG_DECK_FROM = 20;

/** The most characters of a row's section name (the server keeps the same). */
export const SECTION_CHARS = 80;

/** A row's section as the split reads it: trimmed, spaces folded, held to SECTION_CHARS; "" for none. */
export const sectionName = (s: string | null | undefined): string =>
  (s ?? "").replace(/\s+/g, " ").trim().slice(0, SECTION_CHARS);

/** A run of consecutive rows in one section: its name, and its first row's index among the rows and how many. */
export type DeckSection = { name: string; first: number; rows: number };

export type DeckSplit = {
  /** Every slide: the cover, the content slides, the openers and the summary. */
  total: number;
  /** The content slides: the rows, held to the ceiling less the cover. */
  content: number;
  /** Section openers (0, or one per section; none under LONG_DECK_FROM unless sections were asked for). */
  openers: number;
  /** A summary slide at the end (never under LONG_DECK_FROM unless sections were asked for). */
  summary: boolean;
  /** The sections the content rows fall in, in order (empty when the outline has fewer than two). */
  sections: DeckSection[];
};

/**
 * The sections of an outline: runs of consecutive rows that share a section name. Rows with none before the first
 * named section join it; a row with none after one stays in the section above it. Fewer than two runs: no sections
 * (an outline in one section has nothing to open).
 */
export function sectionsOf(rows: readonly { section?: string | undefined }[]): DeckSection[] {
  const out: DeckSection[] = [];
  rows.forEach((r, i) => {
    const name = sectionName(r.section);
    const last = out[out.length - 1];
    if (last && (!name || name === last.name)) last.rows += 1;
    else if (!last && !name) out.push({ name: "", first: i, rows: 1 });
    else if (last && last.name === "") {
      // Unnamed rows before the first named section open it.
      last.name = name;
      last.rows += 1;
    } else out.push({ name, first: i, rows: 1 });
  });
  return out.length >= 2 && out.every((s) => s.name) ? out : [];
}

/**
 * The split of a deck of these rows under a ceiling of `max` slides (setting:slides.max_slides). Openers and a summary
 * only for a deck in sections of LONG_DECK_FROM slides or more (its rows held to the ceiling, plus the cover), or one
 * whose analyst asked for sections (`asked`).
 */
export function deckSplit(
  rows: readonly { section?: string | undefined }[],
  max: number,
  asked = false
): DeckSplit {
  const ceiling = Math.max(2, Math.floor(max));
  const content = Math.min(rows.length, ceiling - 1);
  const sections = content > 0 ? sectionsOf(rows.slice(0, content)) : [];
  const long = sections.length > 0 && (asked || content + 1 >= LONG_DECK_FROM);
  let room = ceiling - 1 - content;
  const summary = long && room >= 1;
  if (summary) room -= 1;
  const openers = long && room >= sections.length ? sections.length : 0;
  return { total: 1 + content + openers + (summary ? 1 : 0), content, openers, summary, sections };
}

/** The pages a split adds, in words: "5 section openers and a summary", "a summary"; "" for none. */
export function splitAdded(s: Pick<DeckSplit, "openers" | "summary">): string {
  const extras = [
    ...(s.openers ? [`${s.openers} section opener${s.openers === 1 ? "" : "s"}`] : []),
    ...(s.summary ? ["a summary"] : []),
  ];
  return extras.join(" and ");
}

/** The card's count line: "40 with the cover, 5 section openers and a summary"; "12 with the cover" with none. */
export function splitLine(s: Pick<DeckSplit, "total" | "openers" | "summary">): string {
  const added = splitAdded(s);
  const tail = !added ? "" : s.openers && s.summary ? `, ${added}` : ` and ${added}`;
  return `${s.total} with the cover${tail}`;
}

/** Where each slide of a split falls in the deck: the page of each content row, and each section's opener and span. */
export type SplitPages = {
  /** By content row: its page (the cover is 1). */
  rows: number[];
  /** By section: its name, its opener's page (null when the deck has no openers) and its rows' first and last pages. */
  sections: { name: string; opener: number | null; from: number; to: number; first: number }[];
  /** The summary's page, or null. */
  summary: number | null;
};

/** The pages of a split: the cover first, each section's opener before its rows, the summary last. */
export function splitPages(s: DeckSplit): SplitPages {
  const rows: number[] = [];
  const sections: SplitPages["sections"] = [];
  let page = 2;
  const starts = new Map(s.sections.map((x) => [x.first, x]));
  for (let i = 0; i < s.content; i++) {
    const at = starts.get(i);
    let opener: number | null = null;
    if (at && s.openers) opener = page++;
    if (at) sections.push({ name: at.name, opener, from: page, to: page + at.rows - 1, first: i });
    rows.push(page++);
  }
  return { rows, sections, summary: s.summary ? page : null };
}

/** The pages a deck's maker adds (addedPages): the deck's count, what they are in words, their pages, each row's page. */
export type AddedPages = { total: number; what: string; pages: number[]; rows: number[] };

/**
 * The pages a deck's maker adds to these rows, as its card counts and numbers them (deckSplit, splitPages), for what Moe
 * is told about the card: the deck's count, what is added in words ("4 section openers and a summary") and on which
 * pages, and each row's page. Null when it adds none (a deck under LONG_DECK_FROM whose sections were not asked for,
 * or not in sections; no `max`, the
 * older .pptx path): the rows are then slides 2 on and the count is the rows plus the cover, as always.
 */
export function addedPages(
  rows: readonly { section?: string | undefined }[],
  max: number | null | undefined,
  asked = false
): AddedPages | null {
  if (!max) return null;
  const split = deckSplit(rows, max, asked);
  if (!split.openers && !split.summary) return null;
  const p = splitPages(split);
  return {
    total: split.total,
    what: splitAdded(split),
    pages: [
      ...p.sections.flatMap((x) => (x.opener === null ? [] : [x.opener])),
      ...(p.summary === null ? [] : [p.summary]),
    ],
    rows: p.rows,
  };
}
