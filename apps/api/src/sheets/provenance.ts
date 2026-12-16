/**
 * Where each input of a simplesheet comes from, as code can prove it (walk 18 Nov: the IEA's 13% growth went in as
 * Moe's assumption with an empty Source, the one sourced input had no Sources row, and no URL was anywhere).
 *
 *   citedFacts      the figures this chat cites: each figure an answer writes with a [n] mark whose source n holds it,
 *                   and each figure Moe handed the maker from a source (make_file `figures`, checked at the offer). Each
 *                   with the source's title, web link, page, and the source's own words around it. Never a figure only
 *                   the source holds: "13%" somewhere in a 200,000-character page proves nothing; the chat citing it
 *                   does.
 *   reconcileInputs the model's declarations (inputs.json) against those facts and the analyst's words: an input whose
 *                   value is a cited fact is a source, never Moe's assumption; a source input gets its link; an input
 *                   on the Inputs sheet the model left undeclared but whose value is a cited fact is declared by code.
 *                   A value two sources hold equally is not chosen by code: the model is asked which it used.
 *                   An input declared from a source whose figure no source writes at all (and no cited fact) is
 *                   kept and marked: Moe's assumption, "No source found" (walk 18 Nov: the maker dropped the price
 *                   and every revenue row rather than say so). One from a file Moe made earlier is Moe's assumption,
 *                   carried over: such a file is never a source.
 *
 * Round 3 (walk 18 Nov, re-test 2: all six inputs "Source", the share quoting a chart's axis, the price an unrelated
 * "€5 000", the growth scenarios past growth rates; Moe had told the analyst three were his assumptions). Code keeps
 * "source" only where it can prove one; when in doubt, it is Moe's assumption, kept and marked:
 *   1. What the analyst was told wins: an input whose value Moe declared his own (the offer's "Moe's assumption:"
 *      clauses, or an answer's "my default" sentence: moesOwnWords) is Moe's assumption unless a cited fact holds it.
 *   2. "Source" needs a cited fact (citedFacts: never one from a sentence where Moe calls the figure his own, nor a
 *      quote that is a run of numbers), or a maker's quote that is a real sentence: the value with its unit and scale,
 *      a word of the input's label, not a run of numbers (quoteProves). A source merely writing the digits is no proof.
 *   3. A scenario value (Low, Base, High beside a switch) is Moe's assumption unless it is a cited fact.
 *
 * The model infers; code verifies and keeps the record (file-maker/simplesheet.ts writes it back into inputs.json, the
 * Sources sheet and the Inputs sheet's provenance column).
 */
import {
  CITE_MARKS,
  citeNumbersIn,
  readFigures,
  sentenceAt,
  type ReadFigure,
} from "@simplesurface/shared/figures";
import { normUrl } from "@simplesurface/shared";
import {
  cellOf,
  parseCellRef,
  refsOf,
  sheetNamed,
  webLink,
  type Declared,
  type WorkbookCells,
} from "@simplesurface/sheets-engine";
import type { MakerSource } from "../file-maker/types.js";
import { moesOwnCue, numberRunPct, scenarioWords } from "./words.js";
import { figuresOf, type SourcedFigure } from "../moe-next/sourced-figures.js";

/** A figure this chat cites, with its source as the analyst knows it. */
export type CitedFact = {
  /** The figure's value as the chat wrote it and as the source does (scale applied; a per cent as written: 13). */
  values: number[];
  /** The numbers as written, without their scale ("12.5" of "€12.5 bn"). */
  shown: number[];
  pct: boolean;
  source: string;
  /** The source's web link; empty for the analyst's own file. */
  url: string;
  /** The page it is on, when the source's text marks pages. */
  page: number | null;
  /** The source's own words around the figure: what the Sources sheet quotes. */
  quote: string;
  /** The words the chat wrote it with (the answer's sentence, or the figure Moe passed on). */
  about: string;
};

const isYear = (f: ReadFigure) =>
  f.unit === null &&
  f.scale === 1 &&
  Number.isInteger(f.shown) &&
  f.shown >= 1900 &&
  f.shown <= 2100;

const isYearValue = (v: number): boolean => Number.isInteger(v) && v >= 1900 && v <= 2100;

/** The same figure: both a per cent or neither, and the values within the rounding the first one shows. */
function sameFigure(a: ReadFigure, b: ReadFigure): boolean {
  if ((a.unit === "%") !== (b.unit === "%")) return false;
  const tol = Math.max(a.tolerance ?? 0, 1e-9 * Math.max(1, Math.abs(a.value)));
  return Math.abs(a.value - b.value) <= tol;
}

const STOP = new Set(
  "the and for with from that this year years per unit units total base case high low million billion share price annual".split(
    " "
  )
);
/** A word's stem for matching labels to the chat's words: its first four letters ("grow", "growth", "growing"). */
const wordsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? [])
      .filter((w) => !STOP.has(w))
      .map((w) => w.slice(0, 4))
  );
const shared = (a: string, b: string): number => {
  const x = wordsOf(a);
  const y = wordsOf(b);
  return [...x].filter((w) => y.has(w)).length;
};

/** Words of a label that say nothing of what the input is. */
const LABEL_STOP = new Set(
  "the and for with from that this year years per total case our your its input inputs value values number unit units eur usd gbp".split(
    " "
  )
);
/** A word standing for another in a label's sense ("ASP" is a price, "sales" a market's size). */
const SAME_AS: Record<string, string> = {
  asp: "pric",
  prices: "pric",
  priced: "pric",
  cagr: "grow",
  grew: "grow",
  sales: "mark",
  sold: "mark",
  turnover: "reve",
};
/** A text's content words as stems, keeping share, market, price and growth (which `wordsOf` drops). */
const stemsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? [])
      .filter((w) => !LABEL_STOP.has(w))
      .map((w) => SAME_AS[w] ?? w.slice(0, 4))
  );
/** Whether a text shares a content word with an input's label. */
const sharesLabelWord = (label: string, text: string): boolean => {
  const t = stemsOf(text);
  return [...stemsOf(label)].some((w) => t.has(w));
};

const NUMBER_TOKEN = /^[([]?[-+−]?[€$£¥₹]?\d[\d.,]*%?[)\],;:.]?$|^[€$£¥₹%–—-]$/;
/**
 * A run of numbers, not a sentence: four tokens or more, more than setting:sheets.number_run_pct of them numbers ("0.00%
 * 0.50% 1.00% 1.50% … 85,000", a chart's axis). A short table cell ("Vaillant 25.8%") is not one.
 */
export function numberRun(quote: string): boolean {
  const toks = quote.split(/\s+/).filter(Boolean);
  if (toks.length < 4) return false;
  const n = toks.filter((t) => NUMBER_TOKEN.test(t)).length;
  return n / toks.length > numberRunPct() / 100;
}

/** A label that gives its scale ("EUR million", "m units"): a figure's number without its scale may be the cell's. */
const SCALED_LABEL =
  /\b(?:k|m|mn|mm|bn|million|millions|billion|billions|thousands?|crores?|lakhs?)\b/i;

/**
 * Moe's own figures, as the chat told the analyst (rule 1): the offer's clauses marked "Moe's assumption:" (`mark`),
 * and each sentence of an answer saying a figure is Moe's (rule:sheets.MOES_OWN), with the list a sentence ending ":"
 * introduces ("Three inputs are assumptions, so I've set defaults you can change:" and the lines after it).
 */
export function moesOwnWords(input: {
  answer?: string | null;
  assumptions?: string | null;
  mark?: string;
}): string[] {
  const out: string[] = [];
  const mark = (input.mark ?? "").trim().replace(/:$/, "").toLowerCase();
  if (mark)
    for (const c of (input.assumptions ?? "").split(/;\s+/)) {
      const t = c.trim();
      if (t.toLowerCase().startsWith(mark)) out.push(t.slice(mark.length).replace(/^\s*:\s*/, ""));
    }
  const cue = moesOwnCue();
  const LIST = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;
  const lines = ((input.answer ?? "").split(/\n## Sources\n/)[0] ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!cue.test(line)) continue;
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z])/)) if (cue.test(s)) out.push(s.trim());
    if (!/:\s*$/.test(line)) continue;
    // The list it introduces: its first block, and list items after it.
    let started = false;
    let inBlock = false;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (!l.trim()) {
        inBlock = false;
        continue;
      }
      if (!started || inBlock || LIST.test(l)) {
        out.push(l.trim());
        started = inBlock = true;
      } else break;
    }
  }
  return [...new Set(out.filter(Boolean))];
}

/** The figures of Moe's own words, a bracket's aside and a citation mark left out ("€5,000 (between £3,760 and …)"). */
function moesFigures(words: readonly string[]): ReadFigure[] {
  return words.flatMap((w) =>
    readFigures(
      w
        .replace(CITE_MARKS, (m) => " ".repeat(m.length))
        .replace(/\([^)]*\)/g, (m) => " ".repeat(m.length)),
      { every: true }
    ).filter((f) => !isYear(f))
  );
}

/** The page a place in a PDF's text is on: the last "Page N:" label before it. */
function pageAt(text: string, at: number): number | null {
  let page: number | null = null;
  for (const m of text.slice(0, at).matchAll(/(?:^|\n)\s*Page (\d{1,4}):/g)) page = Number(m[1]);
  return page;
}

/** Significant digits of a number as stored: 7374 has 4, 0.13 has 2, 0.05 and 20 have 1. */
function significant(v: number): number {
  return Math.abs(v)
    .toPrecision(12)
    .replace(/e.*$/, "")
    .replace(".", "")
    .replace(/^0+/, "")
    .replace(/0+$/, "").length;
}

/** The figures this chat cites (see the file's head). */
export function citedFacts(input: {
  answer: string | null | undefined;
  sources: readonly MakerSource[];
  figures?: readonly SourcedFigure[] | null;
}): CitedFact[] {
  const figs = new Map<MakerSource, ReadFigure[]>();
  const figuresIn = (s: MakerSource) => {
    let f = figs.get(s);
    if (!f) figs.set(s, (f = readFigures(s.text, { every: true }).filter((x) => !isYear(x))));
    return f;
  };
  const out: CitedFact[] = [];
  const seen = new Set<string>();
  const add = (src: MakerSource, f: ReadFigure, about: string) => {
    // A file Moe made earlier is not evidence: a figure the chat cites from it is not a fact.
    if (src.moeMade) return;
    // A run of numbers (a chart's axis) states nothing: it is no fact (walk 18 Nov r3).
    const hits = figuresIn(src).filter(
      (g) => sameFigure(f, g) && !numberRun(sentenceAt(src.text, g.start, g.end))
    );
    if (!hits.length) return;
    // Where the source writes it more than once, the place whose words are most like the chat's.
    let best = hits[0]!;
    let most = -1;
    for (const g of hits) {
      const n = shared(sentenceAt(src.text, g.start, g.end), about);
      if (n > most) [best, most] = [g, n];
    }
    const quote = sentenceAt(src.text, best.start, best.end);
    const key = `${src.n}|${quote}|${f.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      values: [...new Set([f.value, best.value])],
      shown: [...new Set([f.shown, best.shown])],
      pct: f.unit === "%",
      source: src.title,
      url: webLink(src.url),
      page: pageAt(src.text, best.start),
      quote,
      about: about.slice(0, 400),
    });
  };

  // The answers: a figure with a [n] mark in its sentence (or, in a table row or a list item, on its line).
  const answer = (input.answer ?? "").split(/\n## Sources\n/)[0] ?? "";
  // A sentence where Moe calls the figure his own cites no fact, whatever mark it carries (rule 1: "€5,000 (my
  // default, between the UK figure and the Swedish price) [3]" cites the bounds, not the €5,000).
  const own = moesOwnWords({ answer });
  const isOwn = (sentence: string) => {
    const t = sentence.trim();
    return !!t && own.some((o) => o.includes(t) || t.includes(o));
  };
  if (answer.trim()) {
    const blanked = answer.replace(CITE_MARKS, (m) => " ".repeat(m.length));
    for (const f of readFigures(blanked, { every: true })) {
      if (isYear(f)) continue;
      const sentence = sentenceAt(answer, f.start, f.end, 400);
      if (isOwn(sentence)) continue;
      const at = answer.indexOf(sentence, Math.max(0, f.start - 800));
      const tail = at >= 0 ? answer.slice(at + sentence.length, at + sentence.length + 16) : "";
      let cites = citeNumbersIn(`${sentence}${tail}`);
      if (!cites.length) {
        const from = answer.lastIndexOf("\n", f.start) + 1;
        const to = answer.indexOf("\n", f.end);
        cites = citeNumbersIn(answer.slice(from, to < 0 ? undefined : to));
      }
      for (const n of cites) {
        const src = input.sources.find((s) => s.n === n);
        if (src) add(src, f, sentence);
      }
    }
  }
  // The figures Moe handed the maker from a source (checked at the offer against what the chat read).
  for (const sf of input.figures ?? []) {
    const src =
      (sf.url ? input.sources.find((s) => normUrl(s.url) === normUrl(sf.url!)) : undefined) ??
      input.sources.find((s) => s.title === sf.source);
    if (!src) continue;
    for (const f of figuresOf(sf.figure)) add(src, f, sf.figure);
  }
  return out;
}

const near = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Whether a cell's value `v` is this fact, with its unit and scale: scale applied, or a per cent as a fraction. The
 * number without its scale ("2.9" of "2.9 million") only when the input's label gives the scale ("m units").
 */
function holds(f: CitedFact, v: number, label: string): boolean {
  const tries = [...f.values, ...(SCALED_LABEL.test(label) ? f.shown : [])];
  if (f.pct) tries.push(...tries.map((t) => t / 100));
  return tries.some((t) => near(t, v));
}

/**
 * The cited facts a cell's value is. A value of one significant digit (5%, 20) is too common to be proof alone: one of
 * the input's words must be in the chat's words for it or the source's. The facts of one source count once.
 */
function factsFor(
  v: number,
  label: string,
  facts: readonly CitedFact[],
  scaleText = label
): CitedFact[] {
  if (isYearValue(v)) return [];
  const hits = facts.filter(
    (f) =>
      holds(f, v, scaleText) && (significant(v) >= 2 || shared(label, `${f.about} ${f.quote}`) >= 1)
  );
  const bySource = new Map<string, CitedFact>();
  for (const f of hits) {
    const k = f.url ? normUrl(f.url) : f.source;
    const had = bySource.get(k);
    if (!had || shared(label, f.about) > shared(label, had.about)) bySource.set(k, f);
  }
  return [...bySource.values()];
}

/** The one fact for an input: one source, or the one source whose words share the most with the label; else null. */
function oneFact(label: string, facts: CitedFact[]): CitedFact | null | "ambiguous" {
  if (!facts.length) return null;
  if (facts.length === 1) return facts[0]!;
  const scored = facts.map((f) => ({ f, n: shared(label, f.about) })).sort((a, b) => b.n - a.n);
  return scored[0]!.n > scored[1]!.n ? scored[0]!.f : "ambiguous";
}

/** A cell's number: typed in, else one reference followed (`='Facts'!C2`, `=C2`), at most four steps. */
export function valueAt(book: WorkbookCells, sheet: string, cell: string): number | null {
  let s = sheet;
  let c = cell;
  for (let i = 0; i < 5; i++) {
    const got = sheetNamed(book, s)?.cells.get(c);
    if (!got) return null;
    if (!got.f) return typeof got.v === "number" && Number.isFinite(got.v) ? got.v : null;
    const f = got.f.trim();
    const other = parseCellRef(f);
    if (other) [s, c] = [other.sheet, other.cell];
    else if (/^\$?[A-Za-z]{1,3}\$?\d{1,7}$/.test(f)) c = f.replace(/\$/g, "").toUpperCase();
    else return typeof got.v === "number" && Number.isFinite(got.v) ? got.v : null;
  }
  return null;
}

/** A cell that is one reference to another sheet's cell (`='Facts'!C2`): an input taken from Facts. */
function linkedCell(book: WorkbookCells, sheet: string, cell: string): boolean {
  const f = sheetNamed(book, sheet)?.cells.get(cell)?.f?.trim();
  const ref = f ? parseCellRef(f) : null;
  return !!ref && ref.sheet.toLowerCase() !== sheet.toLowerCase();
}

/** Every text cell on a cell's row, joined: its label and its unit. */
function rowText(book: WorkbookCells, sheet: string, cell: string): string {
  const row = cellOf(cell)?.row;
  const s = sheetNamed(book, sheet);
  if (!s || !row) return "";
  return [...s.cells]
    .filter(([ref, c]) => cellOf(ref)?.row === row && typeof c.v === "string")
    .map(([, c]) => String(c.v))
    .join(" ")
    .slice(0, 300);
}

/** The text of the row a cell sits on: the first text cell left of it. */
function rowLabel(book: WorkbookCells, sheet: string, cell: string): string {
  const s = sheetNamed(book, sheet);
  const p = cellOf(cell);
  if (!s || !p) return "";
  for (let c = p.col - 1; c >= 1; c--) {
    const v = s.cells.get(`${colName(c)}${p.row}`)?.v;
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 80);
  }
  return "";
}
const colName = (n: number): string => {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‒-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

/** Whether a figure written in a text is the number `v` (as written, scale applied, or a per cent of it). */
function figureIs(f: ReadFigure, v: number): boolean {
  const tries = [f.value, f.shown];
  if (f.unit === "%") tries.push(f.value / 100, f.shown / 100);
  return tries.some((t) => near(t, v));
}

const INPUT_SHEET = /input|assumption/i;

/**
 * Rule 2: whether a maker's quote proves an input's value. It must be the source's own words (the sources the chat read,
 * not a file Moe made), state the value with its unit and scale, share a word with the input's label (share, market,
 * price, growth, or a word standing for one), and be a sentence, not a run of numbers. Walk 18 Nov r3: a chart's axis
 * "0.00% 0.50% 1.00% 1.50% …" for a 1.5% share, and "…the investment cost threshold with €5 000" for a €5,000 price.
 */
export function quoteProves(
  quote: string,
  label: string,
  v: number,
  sourceText: string,
  /** The label with its row's words, for the scale (a Unit column's "m units"). */
  scaleText = label
): boolean {
  const q = squash(quote);
  const at = q ? sourceText.indexOf(q) : -1;
  if (at < 0) return false;
  // The sentence the quote is taken from: a fragment ("fell to 2.31 million units") is read with its sentence.
  const sentence = sentenceAt(sourceText, at, at + q.length, 600);
  if (numberRun(quote) || numberRun(sentence)) return false;
  if (!sharesLabelWord(label, quote) && !sharesLabelWord(label, sentence)) return false;
  const scaled = SCALED_LABEL.test(scaleText);
  return readFigures(quote, { every: true }).some((f) => {
    const tries = [f.value, ...(scaled || f.scale === 1 ? [f.shown] : [])];
    if (f.unit === "%") tries.push(...tries.map((t) => t / 100));
    return tries.some((t) => near(t, v));
  });
}

/**
 * The cells the scenario switch picks among: every cell an INDEX or CHOOSE that takes the switch reads besides it
 * (`=INDEX(Inputs!$B$5:$D$5, Inputs!$B$1)` → B5, C5, D5), as "sheet|cell", the sheet lower-cased.
 */
function scenarioCells(book: WorkbookCells, sw: Declared | undefined): Set<string> {
  const out = new Set<string>();
  if (!sw) return out;
  const key = (sheet: string, col: number, row: number) =>
    `${sheet.toLowerCase()}|${colName(col)}${row}`;
  const swKey = key(sw.sheet, cellOf(sw.cell)?.col ?? 0, cellOf(sw.cell)?.row ?? 0);
  for (const s of book.sheets)
    for (const c of s.cells.values()) {
      const f = c.f;
      if (!f || !/\b(?:INDEX|CHOOSE)\s*\(/i.test(f)) continue;
      const refs = refsOf(f);
      for (const m of f.matchAll(/\b(?:INDEX|CHOOSE)\s*\(/gi)) {
        // The call's span: to its closing bracket.
        let depth = 0;
        let end = f.length;
        for (let i = m.index + m[0].length - 1; i < f.length; i++) {
          if (f[i] === "(") depth++;
          else if (f[i] === ")" && --depth === 0) {
            end = i;
            break;
          }
        }
        const inCall = refs.filter((r) => r.start >= m.index && r.end <= end);
        const sheetOf = (r: (typeof refs)[number]) => r.sheet ?? s.name;
        if (!inCall.some((r) => !r.to && key(sheetOf(r), r.col, r.row) === swKey)) continue;
        for (const r of inCall) {
          const to = r.to ?? { col: r.col, row: r.row };
          for (let col = Math.min(r.col, to.col); col <= Math.max(r.col, to.col); col++)
            for (let row = Math.min(r.row, to.row); row <= Math.max(r.row, to.row); row++)
              if (out.size < 500) out.add(key(sheetOf(r), col, row));
        }
      }
    }
  out.delete(swKey);
  return out;
}

/**
 * Why an input is Moe's own by rules 1 and 3, or null: its value is a figure Moe told the analyst is his (`moes`), or
 * it is one scenario's value (a cell the scenario switch picks among, or, beside a switch, an input whose label names
 * a scenario: Low, Base, High). A cited fact still makes either a source (the caller checks).
 */
export function moesOwnInput(
  book: WorkbookCells,
  inputs: readonly Declared[],
  moes: readonly string[]
): (d: Declared, v: number) => string | null {
  const figs = moesFigures(moes);
  const sw = inputs.find((d) => d.switch);
  const picked = scenarioCells(book, sw);
  const scenario = scenarioWords();
  return (d, v) => {
    if (d.switch || isYearValue(v)) return null;
    if (figs.some((f) => figureIs(f, v))) return "Moe told the analyst it is his";
    if (picked.has(`${d.sheet.toLowerCase()}|${d.cell}`) || (!!sw && scenario.test(d.label)))
      return "a scenario's value";
    return null;
  };
}

export type Reconciled = {
  inputs: Declared[];
  /** What code changed, for the log: "Inputs!C5 assumption → source (IEA …)". */
  changes: string[];
  /** Inputs whose value two sources hold equally: the model says which it used. */
  choices: { cell: string; label: string; value: string; sources: string }[];
};

/** The source a model's declaration names, among the material's: its title as given, else one holding the other. */
function sourceNamed(name: string, sources: readonly MakerSource[]): MakerSource | null {
  const n = squash(name);
  if (!n) return null;
  return (
    sources.find((s) => squash(s.title) === n) ??
    sources.find((s) => {
      const t = squash(s.title);
      return t.length >= 8 && n.length >= 8 && (t.includes(n) || n.includes(t));
    }) ??
    null
  );
}

const at = (sheet: string, cell: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? `${sheet}!${cell}` : `'${sheet}'!${cell}`;

/** The model's declarations reconciled with the chat's cited facts and the analyst's words (see the file's head). */
export function reconcileInputs(args: {
  book: WorkbookCells;
  inputs: Declared[];
  facts: readonly CitedFact[];
  said: string;
  sources: readonly MakerSource[];
  /** "page {{n}}" as the Sources sheet writes a page. */
  page: (n: number) => string;
  /** The Where of an input kept as Moe's assumption: no source holds it, or a file Moe made earlier does. */
  unsourced?: { none: string; moeFile: (name: string) => string };
  /** Moe's own words in this chat: the figures he told the analyst are his (moesOwnWords; rule 1). */
  moes?: readonly string[];
}): Reconciled {
  const { book, facts } = args;
  const said = readFigures(args.said, { every: true });
  // A file Moe made earlier holds no evidence: its text proves no quote.
  const evidence = args.sources.filter((s) => !s.moeMade);
  const sourceText = squash(evidence.map((s) => s.text).join("\n"));
  const unsourced = args.unsourced ?? {
    none: "No source found",
    moeFile: (name: string) => `Carried over from Moe's earlier file ${name}`,
  };
  const ownOf = moesOwnInput(book, args.inputs, args.moes ?? []);
  const asAssumption = (d: Declared, where: string): Declared => ({
    ...d,
    basis: "assumption",
    source: "",
    where,
    quote: "",
    url: "",
  });
  const changes: string[] = [];
  const choices: Reconciled["choices"] = [];
  const fromFact = (d: Declared, f: CitedFact): Declared => ({
    ...d,
    basis: "source",
    source: f.source,
    where: f.page ? args.page(f.page) : "",
    quote: f.quote.slice(0, 500),
    url: f.url,
  });
  const out: Declared[] = [];
  for (const d of args.inputs) {
    const v = valueAt(book, d.sheet, d.cell);
    if (d.switch || v === null) {
      out.push(d);
      continue;
    }
    // The label with its row's words (a Unit column: "m units"), for the scale a figure must be written with.
    const scaleText = `${d.label} ${rowText(book, d.sheet, d.cell)}`;
    const fact = oneFact(d.label, factsFor(v, d.label, facts, scaleText));
    const ask = () =>
      choices.push({
        cell: at(d.sheet, d.cell),
        label: d.label,
        value: String(v),
        sources: factsFor(v, d.label, facts, scaleText)
          .map((f) => f.source)
          .join("; "),
      });
    if (d.basis === "analyst") {
      const theirs = said.some((f) => figureIs(f, v));
      if (theirs || !fact || fact === "ambiguous") out.push(d);
      else {
        out.push(fromFact(d, fact));
        changes.push(`${at(d.sheet, d.cell)} analyst → source (${fact.source})`);
      }
      continue;
    }
    // Rules 1 and 3: a figure Moe told the analyst is his, or a scenario's value, with no cited fact holding it, is
    // Moe's assumption, whatever the maker's label and quote say.
    const own = ownOf(d, v);
    if (own && !fact) {
      if (d.basis === "source") {
        const named = sourceNamed(d.source, args.sources);
        out.push(asAssumption(d, named?.moeMade ? unsourced.moeFile(named.title) : unsourced.none));
        changes.push(`${at(d.sheet, d.cell)} source → assumption (${own})`);
      } else out.push(d);
      continue;
    }
    if (d.basis === "source") {
      // Rule 2: the maker's quote proves the input only as a real sentence stating it (quoteProves).
      const quoted = quoteProves(d.quote, d.label, v, sourceText, scaleText);
      if (!quoted && fact && fact !== "ambiguous") {
        out.push(fromFact(d, fact));
        changes.push(`${at(d.sheet, d.cell)} source quote → the chat's (${fact.source})`);
        continue;
      }
      const named = sourceNamed(d.source, args.sources);
      // A source that is a file Moe made, or a figure neither a cited fact nor a proving quote holds: kept, marked Moe's
      // assumption. (A source merely writing the digits somewhere proves nothing: walk 18 Nov r3.)
      if (named?.moeMade || (!quoted && !fact)) {
        const where = named?.moeMade ? unsourced.moeFile(named.title) : unsourced.none;
        out.push(asAssumption(d, where));
        changes.push(`${at(d.sheet, d.cell)} source → assumption (${where})`);
        continue;
      }
      out.push(
        named && !d.url ? { ...d, source: d.source || named.title, url: webLink(named.url) } : d
      );
      continue;
    }
    // Moe's assumption: never one a cited fact holds.
    if (fact === "ambiguous") {
      ask();
      out.push(d);
    } else if (fact) {
      out.push(fromFact(d, fact));
      changes.push(`${at(d.sheet, d.cell)} assumption → source (${fact.source})`);
    } else out.push(d);
  }

  // An input cell the model did not declare (typed in, or taken from Facts) whose value is a cited fact: declared here.
  const declared = new Set(out.map((d) => `${d.sheet.toLowerCase()}|${d.cell}`));
  for (const sheet of book.sheets) {
    if (!INPUT_SHEET.test(sheet.name)) continue;
    for (const [ref, c] of sheet.cells) {
      const p = cellOf(ref);
      if (!p || p.row === 1 || declared.has(`${sheet.name.toLowerCase()}|${ref}`)) continue;
      if (c.f && !linkedCell(book, sheet.name, ref)) continue;
      const v = valueAt(book, sheet.name, ref);
      if (v === null || isYearValue(v)) continue;
      const label = rowLabel(book, sheet.name, ref);
      const fact = oneFact(label, factsFor(v, label, facts));
      if (!fact || fact === "ambiguous") continue;
      out.push(
        fromFact(
          {
            sheet: sheet.name,
            cell: ref,
            label: label || ref,
            basis: "source",
            source: "",
            where: "",
            quote: "",
            url: "",
            switch: false,
          },
          fact
        )
      );
      changes.push(`${at(sheet.name, ref)} undeclared → source (${fact.source})`);
    }
  }
  return { inputs: out, changes, choices };
}

/** A declared input as inputs.json holds it (code's record of it, written back over the model's). */
export function declOf(d: Declared): Record<string, unknown> {
  return {
    cell: at(d.sheet, d.cell),
    label: d.label,
    basis: d.basis,
    ...(d.source ? { source: d.source } : {}),
    ...(d.where ? { where: d.where } : {}),
    ...(d.quote ? { quote: d.quote } : {}),
    ...(d.url ? { url: d.url } : {}),
    ...(d.switch ? { switch: true } : {}),
  };
}
