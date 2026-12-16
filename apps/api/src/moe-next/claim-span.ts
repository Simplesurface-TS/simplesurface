// The part of a cited page that holds a claim's figures. A document reader cuts a page into fixed-size passages (a PDF
// page that opens with chart axes has them in its first passage, the KPI tiles and the table later, perhaps in the
// next one). A claim that cites one passage of a page is about that page: the citation card quotes, and the claim
// check reads, the span of the page around the claim's figures, never only the passage's head. Pure over the evidence
// store; nothing here calls a model, and the span is never longer than what it replaces.
//
// A claim's numbers are taken from its own text (every number it writes, years aside) and from the shared reader (a
// figure with its unit and rounding). They are found on the page two ways: digit for digit, however the page groups
// them ("176,771" as "176 771", "176 771", "176,771" or "176771"; "21.6%" as "21.6 %" or "21,6"), and by value, a
// figure of the page the shared reader reads that backs the claim's ("about 20%" by "19.8%"). The shared reader does
// not read a plain space as grouping (it would join a table's "176 771 172 664" or a chart's "50 000 100 000" into
// one number), so the digit match is by the claim's own digits, bounded so it never sits inside a longer number.
import { backs, readFigures, type ReadFigure } from "./numbers.js";
import { getSource, type EvidenceStore, type Passage, type StoredPage } from "./evidence.js";
import { placeOf } from "./readers/page.js";
import { PASSAGE_CHARS } from "./readers/types.js";

/** A passage's place label as a reader writes it ("Page 3: ", "Slide 4: "): the place, then one space. */
const LABEL = /^((?:Page|Slide) \d+):[ \t]?/;

/** Characters a page may group digits with: comma, space, no-break space, narrow no-break, thin, apostrophe. */
const SEP = "[,\\u0020\\u00a0\\u202f\\u2009']?";

/**
 * The claim figure's digits as a pattern that finds it on a page however the page groups them. Grouping may fall
 * where Western (every 3) or Indian (3, then every 2) grouping puts it; a decimal point may be a comma; trailing
 * zeros of the decimals are allowed ("21.60"). Never inside a longer number: no digit, and no digit-and-point, on
 * either side. Null for a figure too large to spell (1e21 and up).
 */
export function digitsPattern(f: Pick<ReadFigure, "shown">): RegExp | null {
  const n = Math.abs(f.shown);
  if (!Number.isFinite(n)) return null;
  const s = String(n);
  if (/e/i.test(s)) return null;
  const [int, frac] = s.split(".") as [string, string | undefined];
  let body = "";
  for (let i = 0; i < int.length; i++) {
    const left = int.length - i;
    if (i > 0 && (left % 3 === 0 || (left > 3 && left % 2 === 1))) body += SEP;
    body += int[i];
  }
  body = `(?<int>${body})${frac ? `(?<dec>[.,])${frac}0*` : "(?![.,]\\d)"}`;
  return new RegExp(`(?<!\\d)(?<!\\d[.,])${body}(?!\\d)`, "g");
}

/** A number as a claim writes it: grouped by commas or no-break spaces, or plain; never part of a word ("Q3"). */
const CLAIM_NUMBER =
  /(?<![\p{L}\d.,])(?:\d{1,3}(?:[,\u00a0\u202f\u2009]\d{3})+|\d+)(?:\.\d+)?(?!\d)/gu;
/** A year standing alone ("in 2024"): the period, not a figure. */
const YEAR = /^(?:19|20)\d{2}$/;

/** One number of a claim: how to find its digits, and the figure the shared reader made of it, when it read one. */
type Key = { pattern: RegExp; figure?: ReadFigure };

/** The claim's numbers, once each: the shared reader's figures, then any other number it writes (years aside). */
function keysOf(claim: string): Key[] {
  const keys = new Map<string, Key>();
  for (const f of readFigures(claim)) {
    const p = digitsPattern(f);
    if (p && !keys.has(p.source)) keys.set(p.source, { pattern: p, figure: f });
  }
  for (const m of claim.matchAll(CLAIM_NUMBER)) {
    if (YEAR.test(m[0])) continue;
    const p = digitsPattern({ shown: Number(m[0].replace(/[,\u00a0\u202f\u2009]/g, "")) });
    if (p && !keys.has(p.source)) keys.set(p.source, { pattern: p });
  }
  return [...keys.values()];
}

/** The figures the shared reader reads in a text, kept for the few texts a turn's citations look at again. */
const readCache = new Map<string, ReadFigure[]>();
function figuresIn(text: string): ReadFigure[] {
  let got = readCache.get(text);
  if (!got) {
    got = readFigures(text, { every: true });
    if (readCache.size >= 64) readCache.delete(readCache.keys().next().value!);
    readCache.set(text, got);
  }
  return got;
}

/** The claim's words that say what it is about: letters only, longer than three, lower case, once each. */
const wordsOf = (claim: string): string[] => [
  ...new Set(
    claim
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length > 3)
  ),
];

/** Characters of context kept before the first figure in a window, at most (the row label, the tile's name). */
const LEAD = 120;
/** How far a window's edge moves to sit on a space rather than inside a word. */
const SNAP = 24;

/**
 * The window of `text`, at most `max` characters, that holds the most of the claim's numbers (digit for digit, or a
 * figure that backs one), then the most of its words, then the earliest; with some context before its first number,
 * its edges on line starts or spaces. Null when no number of the claim is in the text. `found` is how many of the
 * claim's numbers the window holds, of `of`.
 */
export function figureWindow(
  text: string,
  claim: string,
  max: number
): { start: number; end: number; found: number; of: number } | null {
  const keys = keysOf(claim);
  if (!keys.length) return null;
  const hits: { k: number; at: number; end: number }[] = [];
  const read = keys.some((k) => k.figure) ? figuresIn(text) : [];
  keys.forEach((key, k) => {
    for (const m of text.matchAll(new RegExp(key.pattern.source, "g")))
      hits.push({ k, at: m.index!, end: m.index! + m[0].length });
    if (key.figure)
      for (const f of read)
        if (backs(key.figure, f)) hits.push({ k, at: f.start, end: Math.max(f.start, f.end) });
  });
  if (!hits.length) return null;
  hits.sort((a, b) => a.at - b.at);
  const words = wordsOf(claim);
  const lead = Math.min(LEAD, Math.floor(max / 4));
  let best: { start: number; end: number; found: number; words: number } | null = null;
  for (const h of hits) {
    let start = Math.max(0, h.at - lead);
    const end = Math.min(text.length, start + max);
    start = Math.max(0, end - max);
    const inside = new Set(hits.filter((x) => x.at >= start && x.end <= end).map((x) => x.k));
    const slice = text.slice(start, end).toLowerCase();
    const w = words.filter((x) => slice.includes(x)).length;
    if (
      !best ||
      inside.size > best.found ||
      (inside.size === best.found && w > best.words) ||
      (inside.size === best.found && w === best.words && start < best.start)
    )
      best = { start, end, found: inside.size, words: w };
  }
  let { start, end } = best!;
  const held = hits.filter((x) => x.at >= start && x.end <= end);
  const first = held.length ? held[0]!.at : start;
  const last = held.length ? Math.max(...held.map((x) => x.end)) : end;
  // Edges on whitespace, never past a number the window holds.
  if (start > 0) {
    // At a line's start when one is near (a table row from its label), else after a space.
    const head = text.slice(start, Math.min(first, start + 2 * SNAP));
    const nl = head.indexOf("\n");
    const sp = nl >= 0 ? nl : head.slice(0, SNAP).search(/\s/);
    if (sp >= 0) start += sp + 1;
  }
  if (end < text.length) {
    const from = Math.max(last, end - SNAP);
    const sp = text.slice(from, end).search(/\s\S*$/);
    if (sp >= 0) end = from + sp;
  }
  return { start, end, found: best!.found, of: keys.length };
}

/**
 * A stored document's pieces by place label ("Page 3"), each as stored with its label taken off and nothing trimmed,
 * so a page cut into full-size slices joins back exactly. Split once per stored page.
 */
const pieceCache = new WeakMap<StoredPage, Map<string, { body: string; whole: boolean }[]>>();

function storedPieces(stored: StoredPage, label: string): { body: string; whole: boolean }[] {
  let byLabel = pieceCache.get(stored);
  if (!byLabel) {
    byLabel = new Map();
    // The reader's passages were joined by one blank line, each starting with its place.
    for (const piece of stored.text.split(/\n\n(?=(?:Page|Slide) \d+:)/)) {
      const m = LABEL.exec(piece);
      if (!m) continue;
      const list = byLabel.get(m[1]!) ?? [];
      // A full-size slice was cut mid-paragraph: the next piece of the page runs straight on from it.
      list.push({ body: piece.slice(m[0].length), whole: piece.length < PASSAGE_CHARS });
      byLabel.set(m[1]!, list);
    }
    pieceCache.set(stored, byLabel);
  }
  return byLabel.get(label) ?? [];
}

/**
 * The whole text of the page (or slide) a passage sits on, its labels taken off: the stored document's pieces of
 * that page when the document was kept whole (a reader's full-size slices joined back exactly, so a number cut in two
 * is whole again), else the passages of it Moe was shown, a line apart. Null for a passage with no place.
 */
export function pageOf(
  ev: EvidenceStore,
  passage: Passage
): { page: number; label: string; text: string } | null {
  const page = placeOf(passage.text);
  const label = LABEL.exec(passage.text)?.[1];
  if (page === null || !label) return null;
  const stored = ev.pages[passage.sourceId];
  let pieces = stored ? storedPieces(stored, label) : [];
  if (!pieces.length)
    pieces = ev.passages
      .filter((p) => p.sourceId === passage.sourceId && LABEL.exec(p.text)?.[1] === label)
      .map((p) => ({ body: p.text.replace(LABEL, ""), whole: true }));
  if (!pieces.length) pieces = [{ body: passage.text.replace(LABEL, ""), whole: true }];
  let text = "";
  pieces.forEach((p, i) => {
    text += i === 0 ? p.body : `${pieces[i - 1]!.whole ? "\n" : ""}${p.body}`;
  });
  return { page, label, text };
}

/** A span of a cited page: its text labelled as the passage is ("Page 3: …"), and the page it is on (null: none). */
export type ClaimSpan = { text: string; page: number | null };

/**
 * What a claim citing `passageId` is read against, at most `max` characters, or null for the passage as it is:
 *   - for the claim check: the window of the passage's page that holds more of the claim's numbers than the whole
 *     passage does (a page a reader cut into several passages; never another page, never a passage with no place);
 *   - with `narrow` (a citation card's short quote): the window of the page around the claim's numbers, unless the
 *     passage's own window holds more of them; for a passage with no page, its own window when it is longer than
 *     `max`. A short passage that holds every number of the claim is quoted as it is.
 */
export function claimSpan(
  ev: EvidenceStore,
  passageId: string,
  claim: string,
  max: number,
  opts: { narrow?: boolean } = {}
): ClaimSpan | null {
  const passage = ev.passages.find((p) => p.id === passageId);
  if (!passage || !claim.trim()) return null;
  const source = getSource(ev, passage.sourceId);
  if (!source || source.kind === "calc") return null;
  const label = LABEL.exec(passage.text);
  const own = passage.text.slice(label ? label[0].length : 0);
  const room = max - (label ? label[1]!.length + 2 : 0);
  const fits = passage.text.length <= max;
  // What the passage holds of the claim's numbers: in a window as long as the span may be, or (no cutting) in all of it.
  const mine = figureWindow(own, claim, opts.narrow && !fits ? room : Math.max(1, own.length));
  if (opts.narrow && fits && mine && mine.found === mine.of) return null;
  const page = pageOf(ev, passage);
  if (page) {
    const wide = figureWindow(page.text, claim, max - page.label.length - 2);
    const better = opts.narrow
      ? !!wide && wide.found >= (mine?.found ?? 0)
      : !!wide && wide.found > (mine?.found ?? 0);
    if (wide && better)
      return {
        text: `${page.label}: ${page.text.slice(wide.start, wide.end).trim()}`,
        page: page.page,
      };
  }
  if (!opts.narrow || fits || !mine) return null;
  const text = own.slice(mine.start, mine.end).trim();
  return { text: label ? `${label[1]}: ${text}` : text, page: placeOf(passage.text) };
}

/** A passage as a claim is read against it: its span when it has one ({@link claimSpan}), else its text. */
export const passageForClaim = (
  ev: EvidenceStore,
  passage: Passage,
  claim: string,
  max: number,
  opts: { narrow?: boolean } = {}
): string => claimSpan(ev, passage.id, claim, max, opts)?.text ?? passage.text;

/**
 * The claim figure is written, digits for digits, in one of these texts in a form the shared reader does not read as
 * that number: its digits grouped by a plain space or an apostrophe ("176 771", "1'250"), or a decimal comma
 * ("21,6"). Any other form the reader reads, so its record (unit and all) is what backs the figure, never this.
 */
export const writtenIn = (f: Pick<ReadFigure, "shown">, texts: readonly string[]): boolean => {
  const p = digitsPattern(f);
  if (!p) return false;
  return texts.some((t) => {
    for (const m of t.matchAll(p))
      if (/[ ']/.test(m.groups?.int ?? "") || m.groups?.dec === ",") return true;
    return false;
  });
};

export { PASSAGE_CHARS as SPAN_CHARS };
