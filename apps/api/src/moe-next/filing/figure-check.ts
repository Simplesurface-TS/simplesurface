/**
 * Filing — no figure without its source (#97 step 2). Code only, no model call.
 *
 * Before a part is written, each figure in it is looked up in the figure ledger of the source its sentence (or table
 * row) cites: the records made when Moe read the page (or kept its excerpt), see ../figures-ledger.ts. Numbers are
 * read the way people write them (../numbers.ts, the shared reader): "60 per cent" and "60%", "15 to 30 per cent" and "15–30%", "€430,000" and
 * "€430K", "$2.5m" and "$2.5M", "11,49,307" and "1,149,307", "Rs 726 cr" and "Rs 7,258 million". A qualifier the source gives ("over", "more than", "at least", "about", "+") must survive:
 *
 *   - the figure is in the source as written            → nothing to do;
 *   - it is there with a qualifier the text dropped     → the qualifier is put back ("$2.5M" → "$2.5M+",
 *                                                         "€430K" → "over €430K");
 *   - the text gives another qualifier than the source  → the source's own figure is written in its place ("$2.5m+"),
 *                                                         and the filing says so (leave-out.ts replacedNote);
 *   - no cited source has it                            → "(estimate)" for a figure Moe marked approximate or a
 *                                                         range (Moe's own estimate); else the figure's clause,
 *                                                         sentence, cell or row is left out (leave-out.ts) and the
 *                                                         filing says so. That holds when Moe only saw the cited
 *                                                         sources as search results, or read only part of the page:
 *                                                         the simpledoc never carries a check note (CEO, 22 Oct);
 *   - the sentence cites nothing                        → left out the same way. "A missing number beats an
 *                                                         unsourced one" (Joshua, 19 Oct).
 *
 * The "(estimate)" note always follows the whole figure: its scale, its currency, what a rate is per, a range's last end.
 *
 * A bare number in a table cell ("92,500" under "INR crore") is read in its column's unit, else its row label's
 * ("Revenue (USD million)"): it is INR 92,500 crore, the source's "INR 925 billion". It still matches a source number
 * with the same digits, as written.
 *
 * Citations are the writer's bare `[n]` in the filing's local numbers. A source with no ledger at all is not checked
 * (and says nothing).
 */
import {
  backs,
  extractFigures,
  NUMBER,
  parseNumber,
  SCALE_WORD,
  SCALES,
  sameValue,
  type Figure,
  type SourceFigures,
} from "../numbers.js";
import { asWritten, figuresInUnits } from "../figures-ledger.js";
import { mapUnits, sourceable, tableCitations } from "../update/guards.js";
import { FLAG_RE, MOE_ESTIMATE } from "./check-notes.js";
import { coveringCites, fingerprinted, markAt, markedFigures, restatedCites } from "./covered.js";
import { analystRates, DERIVED_NOTE, FORECAST_WORDS, workedOut } from "./derived.js";
import {
  cut,
  remap,
  removalOf,
  removedText,
  tableName,
  type LeftOut,
  type Replaced,
  type Span,
} from "./leave-out.js";

// The note's words and pattern live in ./check-notes.ts (a file's writer strips them there).
export { FLAG_RE, MOE_ESTIMATE };

/**
 * The note after a figure no cited source bears out, or null when the figure is left out. A figure Moe marked
 * approximate ("~", about …), or a range, is Moe's own estimate. Any other figure that is in none of its cited sources
 * has no source and is left out, whether Moe read the page whole, only part of it, or only saw it as a search result.
 */
function unbacked(f: Figure): string | null {
  return f.qualifier === "about" || f.range ? MOE_ESTIMATE : null;
}

/* ───────────────────────── the figures of a part ───────────────────────── */

/** Blanks the notes the check already wrote (same length), so a figure inside one is not checked again. */
const withoutNotes = (md: string): string => md.replace(FLAG_RE, (m) => " ".repeat(m.length));

/** The calculation results a figure may be one of, as records: one id per result line ("C1", "C2" …). */
export function calcRecords(calcs: string | readonly Figure[]): Figure[] {
  if (typeof calcs !== "string") return [...calcs];
  return calcs
    .split("\n")
    .filter((l) => l.trim())
    .flatMap(
      (line, i) => extractFigures(line, { sourceId: `C${i + 1}`, how: "calculate" }).figures
    );
}

/**
 * The working of each calculation: the numbers its expression was worked from ("176771 * 1.05 ^ 5"), and a growth
 * factor or a fraction read as the rate it is (1.05 and 0.05 are "5%"). A figure that is one of them is the
 * calculation's input, as good as its result (cite.ts reads a cited calculation the same way): a model's growth rate
 * stays beside the total it gives. Records carry their expression (`derived`); a line "expression = result" gives its
 * left side.
 */
function calcWorking(calcs: string | readonly Figure[]): Figure[] {
  const expressions: { id: string; expression: string }[] =
    typeof calcs === "string"
      ? calcs.split("\n").flatMap((line, i) => {
          // Only a left side that is arithmetic ("176771 * 1.05^5 = …"), never a result restated in another unit.
          const left = line.split("=")[0]!;
          return line.includes("=") && /\d\s*[*/×÷+^−-]\s*[\d(]/.test(left)
            ? [{ id: `C${i + 1}`, expression: left }]
            : [];
        })
      : calcs.flatMap((f) =>
          f.derived?.expression ? [{ id: f.sourceId, expression: f.derived.expression }] : []
        );
  const seen = new Set<string>();
  const out: Figure[] = [];
  for (const { id, expression } of expressions) {
    if (seen.has(expression)) continue;
    seen.add(expression);
    const numbers = readNumbers(expression);
    const rates = numbers.flatMap((n) =>
      n > 1 && n < 2 ? [(n - 1) * 100] : n > 0 && n < 1 ? [n * 100] : []
    );
    const text = [
      ...numbers.map(String),
      ...rates.map((r) => `${Number(r.toPrecision(12))}%`),
    ].join("; ");
    out.push(...extractFigures(text, { sourceId: `${id}:working`, how: "calculate" }).figures);
  }
  return out;
}

/** The numbers an expression is written with, as plain values ("1,77,771" and "176 771" are one number each). */
function readNumbers(expression: string): number[] {
  return [...expression.matchAll(/\d[\d,_]*(?:\.\d+)?/g)]
    .map((m) => Number(m[0].replace(/[,_]/g, "")))
    .filter((n) => Number.isFinite(n));
}

/**
 * The paragraph directly above each table (its caption, the working's natural place: "Growth applied to MSEK 176 771
 * over five years. Rates: base 4%, high 7%, low 1%."), as a span of `markdown`, with the table's own span.
 */
function captionsOf(markdown: string): { caption: Span; table: Span }[] {
  const out: { caption: Span; table: Span }[] = [];
  const lines = markdown.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  const isTable = (l: string) => l.trimStart().startsWith("|");
  const isProse = (l: string) =>
    !!l.trim() && !isTable(l) && !/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~)/.test(l);
  for (let i = 0; i < lines.length; i++) {
    if (!isTable(lines[i]!) || (i > 0 && isTable(lines[i - 1]!))) continue;
    let end = i;
    while (end + 1 < lines.length && isTable(lines[end + 1]!)) end++;
    const table = { start: starts[i]!, end: starts[end]! + lines[end]!.length };
    let k = i - 1;
    if (k >= 0 && !lines[k]!.trim()) k--;
    if (k < 0 || !isProse(lines[k]!)) continue;
    let first = k;
    while (first - 1 >= 0 && isProse(lines[first - 1]!)) first--;
    out.push({ caption: { start: starts[first]!, end: starts[k]! + lines[k]!.length }, table });
  }
  return out;
}

/**
 * Which calculation each figure of a sentence or table row (`unit`) is, if any: one of its results (in any of the
 * figure's readings; the shared reader reads "225 609" as one number), or the working of a calculation whose result
 * stands beside it: in the same sentence or row, or, for a table's caption, in the table's rows (a scenario's growth
 * rate beside the total it gives; never a rate standing alone elsewhere). `inText`: the figures' positions are
 * `markdown`'s (figures read from a unit on its own are matched by value alone, and by their own unit only). `clean`
 * blanks what must not be read (the check's own notes) without moving anything.
 */
export function calcBacking(
  markdown: string,
  calcs: string | readonly Figure[],
  clean: (md: string) => string = (md) => md
): (unit: readonly Figure[], inText?: boolean) => (Figure | undefined)[] {
  const results = calcRecords(calcs);
  const working = calcWorking(calcs);
  if (!results.length) return (unit) => unit.map(() => undefined);
  const among = (pool: readonly Figure[], readings: Figure[]) =>
    pool.find((c) => readings.some((r) => sameValue(r, c)));
  const readings = (f: Figure) => {
    const bare = asWritten(f);
    return bare ? [f, bare] : [f];
  };
  const text = clean(markdown);
  const resultOf = (f: Figure) => among(results, readings(f));
  // Each caption, with the calculations whose results its table's rows state.
  const all = figuresInUnits(text);
  const captions = captionsOf(text).map(({ caption, table }) => ({
    caption,
    stated: new Set(
      all
        .filter((f) => f.at >= table.start && f.end <= table.end)
        .flatMap((f) => {
          const c = resultOf(f);
          return c ? [c.sourceId] : [];
        })
    ),
  }));
  return (unit, inText = true) => {
    const found = unit.map((f) => resultOf(f));
    const stated = new Set(found.flatMap((c) => (c ? [c.sourceId] : [])));
    if (inText)
      for (const c of captions)
        if (unit.some((f) => f.at >= c.caption.start && f.end <= c.caption.end))
          for (const id of c.stated) stated.add(id);
    const theirs = working.filter((w) => stated.has(w.sourceId.replace(/:working$/, "")));
    if (!theirs.length) return found;
    return unit.map((f, i) => found[i] ?? among(theirs, readings(f)));
  };
}

/* ───────────────────────── the check ───────────────────────── */

/** Words that make a figure a fall: "a 6% organic decline", "revenues decreased 6%". */
const FALL_WORDS =
  /\b(?:declin|decreas|fell\b|falls?\b|falling|drop|down\b|lower|reduc|contract|shr[aiu]nk)/i;

/**
 * The same fall, one side with a minus and the other in words (staging 12 Nov, round 2549c887: the cell "−6%" under
 * "Organic revenue growth" against the report's "corresponding to a 6% organic decline").
 */
function backsBySign(claim: Figure, source: Figure, unit: string): boolean {
  const flips =
    (claim.value < 0 && source.value > 0 && FALL_WORDS.test(source.sentence)) ||
    (claim.value > 0 && source.value < 0 && FALL_WORDS.test(unit));
  return flips && backs({ ...claim, value: -claim.value, shown: -claim.shown }, source);
}

/** Bare citations in a unit: "[3]", "[1, 4]" (never a link, never a year). */
const CITES = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g;

/** The words a qualifier goes back as ("~" reads "about"). */
const QUALIFIER_BACK: Record<string, string> = {
  "~": "about",
  "≈": "about",
  ">": "more than",
  "<": "less than",
  "≥": "at least",
  "≤": "at most",
};

export type FigureCheck = {
  markdown: string;
  /** Qualifiers put back from the source. */
  restored: number;
  /** Figures the cited sources did not bear out as written: noted "(estimate)", left out, or written as the source writes them. */
  flagged: number;
  /** Sentences or rows with a figure that had no source: each had its figure's clause, sentence, cell or row left out. */
  noSource: number;
  /** What was left out of the part, by size (leave-out.ts), for the filed line. */
  leftOut: LeftOut[];
  /**
   * T12 (data loss): table rows with a figure no cited source bears out. A row is never left out of a filed table:
   * it goes in as written, and the filed line names it so the analyst can check it (leave-out.ts keptNote).
   */
  unchecked: LeftOut[];
  /** Figures written as their cited source writes them (the text had another qualifier). */
  replaced: Replaced[];
  /**
   * The ids of the records that backed the part's figures: the cited sources' figures, calculations, a rate the
   * analyst wrote (`analyst:6%`), and a figure worked out from a backed one at that rate (`derived:<base id>`).
   */
  backedBy: string[];
};

/** What else the check may know: the analyst's own messages, whose growth rates a forecast may be worked out at. */
type FigureCheckOptions = {
  said?: readonly string[];
  /**
   * Add to simpledoc (T12, data loss): a table row is never left out (it goes in as written and is named in
   * `unchecked`; a cell whose row still reads without it goes as before), and a figure the analyst stated in `said`
   * is theirs, never left out for want of a page.
   * Off for every other caller (decks, edits), whose checks stay as they are.
   */
  filing?: boolean;
};

/**
 * Checks every figure of a part against the ledgers of the sources it cites, and writes what it finds into the text
 * (qualifiers back, "(estimate)", figures with no source left out). `ledgerOf` gives a local source number's ledger (null: Moe stored
 * nothing for it). `calcs` holds the results of the calculations Moe ran, as records (or, until they are persisted,
 * one result per line, in each unit each was stated in): a figure that is one of them, after scale and within the
 * figure's rounding ("≈Rs 726 cr" and 7,258.4 INR million), is backed by it.
 *
 * A figure worked out in the text from a figure a cited source backs and a growth rate the analyst wrote (`said`;
 * derived.ts) is backed too: "starting from the reported 2024 figure and growing 6% a year" makes the 2025–2029 rows.
 * It stays marked as a forecast: when its sentence, row, table header and caption say nothing of it, "(forecast)" is
 * written after it.
 */
export function checkFigures(
  markdown: string,
  ledgerOf: (n: number) => SourceFigures | null,
  calcs: string | readonly Figure[] = "",
  opts: FigureCheckOptions = {}
): FigureCheck {
  const out: FigureCheck = {
    markdown,
    restored: 0,
    flagged: 0,
    noSource: 0,
    leftOut: [],
    unchecked: [],
    replaced: [],
    backedBy: [],
  };
  const backed = new Set<string>();
  // The figures the analyst stated in their own messages: theirs, never left out for want of a page (T12, 26 Nov:
  // the analyst's own 600,000 was said to have no source).
  const theirs = opts.filing ? figuresInUnits((opts.said ?? []).join("\n\n")) : [];
  // The calculation each figure is, if any: a result, or the working it was worked from.
  const calcOf = calcBacking(markdown, calcs, withoutNotes);
  const readingsOf = (f: Figure): Figure[] => {
    const bare = asWritten(f);
    return bare ? [f, bare] : [f];
  };
  const analystsOwn = (f: Figure): Figure | undefined =>
    theirs.find((t) => readingsOf(f).some((r) => sameValue(r, t)));
  const citesOf = (text: string) =>
    [...text.matchAll(CITES)].flatMap((m) => m[1]!.split(",").map((x) => Number(x.trim())));
  // What backs each table's rows that cite nothing themselves: its caption paragraph, its own rows, the citations after it.
  const tables = tableCitations(markdown, citesOf);
  let table = -1;
  // The part's figures, read once as records; each unit takes those inside it.
  const claims = figuresInUnits(withoutNotes(markdown));
  // The analyst's growth rates, and the figures of the part a cited source or a calculation backs: what a forecast may
  // be worked out from (derived.ts).
  const rates = analystRates(opts.said ?? []);
  const backedOf = backedIn(markdown, citesOf, ledgerOf, calcOf);
  let bases: Figure[] | null = null;
  const basesOf = () => (bases ??= claims.filter(backedOf));
  const captions = captionsOf(markdown);
  const lineAt = (at: number) => {
    const start = markdown.lastIndexOf("\n", at - 1) + 1;
    const end = markdown.indexOf("\n", at);
    return markdown.slice(start, end < 0 ? markdown.length : end);
  };
  // The figures of the part's sentences and rows that carry a citation of their own, with it (covered.ts restated).
  const marked = markedFigures(markdown, claims, citesOf);
  let header = "";
  let cursor = 0;
  out.markdown = mapUnits(markdown, (unit, kind, row) => {
    if (kind === "row" && row?.header) {
      table++;
      header = unit;
      return undefined;
    }
    // Where the unit sits in the part (units come in order); a unit that cannot be found is read on its own.
    const found = markdown.indexOf(unit, cursor);
    if (found >= 0) cursor = found + unit.length;
    const base = Math.max(found, 0);
    const inUnit =
      found >= 0
        ? claims.filter((f) => f.at >= found && f.end <= found + unit.length)
        : figuresInUnits(withoutNotes(unit));
    const startOf = (f: Figure) => f.at - base;
    const endOf = (f: Figure) => f.end - base;
    // Where each range ends: its first end's note goes there too.
    const rangeEnd = new Map<Figure, number>();
    inUnit.forEach((f, i) => {
      const next = inUnit[i + 1];
      if (f.range && next?.range && next.at > f.at) {
        rangeEnd.set(f, endOf(next));
        rangeEnd.set(next, endOf(next));
      }
    });
    // Figures to leave out (spans in the unit), and the edits that stay: notes, qualifiers put back, a figure
    // written as its source writes it, the forecast mark.
    const gone: Span[] = [];
    const edits: { at: number; end?: number; insert: string }[] = [];
    const spanOf = (f: Figure): Span => ({
      start: startOf(f),
      end: rangeEnd.get(f) ?? endOf(f),
    });
    // What says this unit's figures are worked out: its paragraph; a row's own words, its table's header and caption.
    const context = (): string => {
      if (kind === "prose") return found >= 0 ? lineAt(found) : unit;
      const caption = captions.find((c) => found >= c.table.start && found <= c.table.end);
      return `${unit} ${header} ${caption ? markdown.slice(caption.caption.start, caption.caption.end) : ""}`;
    };
    const figures: Figure[] = [];
    const calcHits = calcOf(inUnit, found >= 0);
    inUnit.forEach((f, i) => {
      // A figure that needs no page of its own (derived.ts workedOut, the one rule of every check).
      const worked = workedOut(f, {
        calc: calcHits[i],
        context: context(),
        rates,
        bases: basesOf,
        // A figure a cited source states is looked up as written, never read as a sum by chance.
        beside: backedOf(f) ? [] : inUnit,
        backed: backedOf,
      });
      if (!worked) {
        const own = sourceable(f) ? analystsOwn(f) : undefined;
        if (own) backed.add(`analyst:${own.raw}`);
        else figures.push(f);
        return;
      }
      if (worked.kind === "calc") backed.add(worked.id);
      // The analyst's own rate, where the text says it is theirs or an assumption.
      else if (worked.kind === "rate") backed.add(`analyst:${worked.rate.raw}`);
      // Worked out from a backed figure at the analyst's rate: backed, and marked as a forecast.
      else if (worked.kind === "forecast") {
        backed.add(`derived:${worked.base.id}`);
        if (!FORECAST_WORDS.test(context()))
          edits.push({ at: endOf(f), insert: ` ${DERIVED_NOTE}` });
      }
      // A share, change, ratio, difference or sum of two backed figures beside it, recomputed.
      else backed.add(`${worked.op}:${worked.a.id}/${worked.b.id}`);
    });
    const cites = citesOf(unit);
    // A table row with no citation of its own is backed by the table's: its caption paragraph, its rows, after it. A
    // sentence with none has none: a nearby mark never sources it on one number's say-so (PR 1073 review, M1).
    let backing = cites.length ? cites : kind === "row" ? (tables[table] ?? []) : [];
    // Two narrower readings keep it (covered.ts): every figure restated from a cited sentence or row of the same text,
    // or its line's closing mark citing a source that states all of its figures in one place. It takes that citation,
    // and each figure is still checked against it below, as for any marked sentence.
    if (!backing.length && kind === "prose" && figures.some(sourceable)) {
      const carried = restatedCites(figures, marked);
      const covering =
        carried.length || found < 0
          ? carried
          : coveringCites(markdown, found + unit.length, CITES, citesOf);
      const ledgers = covering.flatMap((n) => {
        const l = ledgerOf(n);
        return l ? [l] : [];
      });
      if (
        covering.length &&
        (carried.length ||
          fingerprinted(figures, ledgers, (r, s) => backs(r, s) || backsBySign(r, s, unit)))
      ) {
        backing = covering;
        edits.push({ at: markAt(unit), insert: ` [${covering.join(", ")}]` });
      }
    }
    if (!figures.length && !edits.length) return undefined;
    if (!figures.length) {
      // Nothing to look up: only the forecast marks to write.
    } else if (!backing.length) {
      // The sentence or row cites nothing: each figure worth a source goes with its clause, sentence, cell or row.
      for (const f of figures) if (sourceable(f)) gone.push(spanOf(f));
      if (!gone.length && !edits.length) return undefined;
    } else {
      const stored = backing.flatMap((n) => {
        const ledger = ledgerOf(n);
        return ledger ? [{ n, ledger }] : [];
      });
      // A source with no ledger is not checked (and says nothing).
      if (!stored.length && !edits.length) return undefined;
      for (const f of stored.length ? figures : []) {
        const asRead = readingsOf(f);
        const matches = stored.flatMap(({ ledger }) =>
          ledger.figures.filter((s) => asRead.some((r) => backs(r, s) || backsBySign(r, s, unit)))
        );
        if (!matches.length) {
          const note = unbacked(f);
          if (note === null) {
            // In none of its cited sources: no source for it.
            out.flagged++;
            if (sourceable(f)) gone.push(spanOf(f));
            continue;
          }
          out.flagged++;
          // One note per range, after its last end ("~2,000–3,000 (estimate)"), never inside it.
          const at = rangeEnd.get(f) ?? endOf(f);
          if (!edits.some((e) => e.at === at)) edits.push({ at, insert: ` ${note}` });
          continue;
        }
        backed.add(matches[0]!.id);
        if (matches.some((s) => s.qualifier === f.qualifier)) continue;
        // The writer added a qualifier the source does not have: not a dropped one.
        if (f.qualifier && matches.some((s) => s.qualifier === null)) continue;
        const source = matches.find((s) => s.qualifier)!;
        if (f.qualifier === null && source.qualifierText) {
          out.restored++;
          if (source.qualifierText === "+") edits.push({ at: endOf(f), insert: "+" });
          else {
            const word = QUALIFIER_BACK[source.qualifierText] ?? source.qualifierText.toLowerCase();
            edits.push({ at: startOf(f), insert: `${word} ` });
          }
          continue;
        }
        // The text gives another qualifier than the source: the source's own figure is written in its place.
        let from = startOf(f);
        const q = f.qualifierText;
        if (q) {
          const before = unit.slice(0, from);
          const lead = before.trimEnd();
          if (lead.toLowerCase().endsWith(q.toLowerCase())) from = lead.length - q.length;
        }
        out.flagged++;
        out.replaced.push({ from: unit.slice(from, endOf(f)).trim(), to: source.raw });
        edits.push({ at: from, end: endOf(f), insert: source.raw });
      }
    }
    // What is left out goes first; the other edits move with the text, and one inside what went is gone with it.
    let text = unit;
    let ranges: Span[] = [];
    const removal = gone.length ? removalOf(unit, kind, gone) : null;
    if (removal?.level === "row" && opts.filing) {
      // T12 (data loss; 28 Nov F1, live C8): a row of a filed table is never left out. It goes in as written and the
      // filed line names it, for the analyst to check. (A cell whose row still reads without it goes as before.)
      const named = header ? tableName(header) : "";
      out.unchecked.push({ level: "row", text: unit.trim(), ...(named ? { table: named } : {}) });
    } else if (removal) {
      out.noSource++;
      const named = kind === "row" && header ? tableName(header) : "";
      const part: LeftOut = {
        level: removal.level,
        text: removedText(unit, removal),
        ...(named ? { table: named } : {}),
      };
      for (let i = 0; i < removal.count; i++) out.leftOut.push(part);
      if (removal.level === "sentence" || removal.level === "row") return "";
      ranges = removal.ranges;
      text = cut(unit, ranges);
    }
    const moved = edits.flatMap((e) => {
      const at = remap(e.at, ranges);
      const end = e.end === undefined ? undefined : remap(e.end, ranges);
      return at === null || end === null ? [] : [{ at, end, insert: e.insert }];
    });
    if (!moved.length && !ranges.length) return undefined;
    // A qualifier put back at the start of a sentence starts it with a capital.
    const lead = /^\s*[*_]*/.exec(text)![0].length;
    for (const e of moved.sort((x, y) => y.at - x.at)) {
      const insert = e.at <= lead ? e.insert.charAt(0).toUpperCase() + e.insert.slice(1) : e.insert;
      text = `${text.slice(0, e.at)}${insert}${text.slice(e.end ?? e.at)}`;
    }
    return text;
  });
  out.backedBy = [...backed];
  return out;
}

/**
 * Whether a calculation, or a source the part cites anywhere, backs a figure of the part: what a forecast
 * is grown from and what a share or a sum is worked out from (derived.ts). Each figure is still checked in its own
 * sentence or row. Asked once per figure.
 */
function backedIn(
  markdown: string,
  citesOf: (text: string) => number[],
  ledgerOf: (n: number) => SourceFigures | null,
  calcOf: ReturnType<typeof calcBacking>
): (f: Figure) => boolean {
  let ledgers: SourceFigures[] | null = null;
  const seen = new Map<Figure, boolean>();
  return (f) => {
    const known = seen.get(f);
    if (known !== undefined) return known;
    ledgers ??= [...new Set(citesOf(markdown))].flatMap((n) => {
      const l = ledgerOf(n);
      return l ? [l] : [];
    });
    const bare = asWritten(f);
    const asRead = bare ? [f, bare] : [f];
    const yes =
      !!calcOf([f], false)[0] ||
      ledgers.some((l) => l.figures.some((s) => asRead.some((r) => backs(r, s))));
    seen.set(f, yes);
    return yes;
  };
}

/* ───────────────────────── calculations written in an answer ───────────────────────── */

/**
 * "92,500 ÷ 95.15": two numbers and one operator, nothing more (never a chain, never a range's hyphen). "/", "*" and
 * "+" need a space either side, so a fiscal year ("2023/24"), bold markers and "2.5M+" never read as sums.
 */
const WRITTEN_CALC = new RegExp(
  `(?<![\\w.,]|[÷×*/+−-]\\s*)(${NUMBER})(?:\\s*([÷×−])\\s*|\\s+([*/+])\\s+)(${NUMBER})` +
    `(?![\\w,%]|\\.\\d|\\s*[÷×*/+−-]\\s*\\d|\\s?(?:${SCALE_WORD})\\b)`,
  "g"
);

/** A scale as a word code can write after a number (the first single word SCALES gives it). */
const SCALE_WORDS = new Map<number, string>();
for (const [word, scale] of Object.entries(SCALES))
  if (/^[a-z]{4,}$/.test(word) && !SCALE_WORDS.has(scale)) SCALE_WORDS.set(scale, word);
const CODES: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR" };

/** The one scale and unit a number is written with elsewhere in the text; null when none, or when they disagree. */
function writtenWith(n: number, all: Figure[]): { scale: number; unit: string | null } | null {
  const seen = all.filter((f) => f.shown === n && (f.scale !== 1 || f.unit !== null) && !f.range);
  const scales = new Set(seen.map((f) => f.scale));
  if (scales.size !== 1) return null;
  const units = new Set(seen.map((f) => f.unit).filter((u): u is string => u !== null));
  return { scale: [...scales][0]!, unit: units.size === 1 ? [...units][0]! : null };
}

/**
 * The results of the calculations an answer writes out ("92,500 ÷ 95.15"), each in its unit when the text gives it,
 * as calculate's results are written ("972.149 USD crore"), for the figure check's `calcs` (update/material.ts
 * calcText). Only `a op b` with two numbers. The left number's scale and unit are the ones the answer writes it with
 * elsewhere ("Rs 92,500 crore", or a cell under "INR crore"); dividing by a rate written "95.15 INR/USD" turns INR
 * into USD, multiplying turns USD into INR. Where the unit is not known for sure it is left out and the result backs a
 * figure on its value alone, after scale; where the scale is not known, the result is the bare number.
 */
export function writtenCalculations(markdown: string): string[] {
  const all = figuresInUnits(markdown);
  const out: string[] = [];
  for (const m of markdown.matchAll(WRITTEN_CALC)) {
    const a = parseNumber(m[1]!);
    const b = parseNumber(m[4]!);
    const op = m[2] ?? m[3]!;
    const left = writtenWith(a, all);
    const right = writtenWith(b, all);
    const rate = all.find((f) => f.shown === b && f.per);
    let value: number;
    let unit: string | null = left?.unit ?? null;
    if (op === "÷" || op === "/") {
      if (b === 0 || (right && right.scale !== 1)) continue;
      value = a / b;
      unit = rate && unit === rate.unit ? rate.per! : null;
    } else if (op === "×" || op === "*") {
      if (right && right.scale !== 1) continue;
      value = a * b;
      unit = rate && unit === rate.per ? rate.unit : null;
    } else {
      // A sum or a difference: both numbers in one scale.
      if (left && right && left.scale !== right.scale) continue;
      value = op === "+" ? a + b : a - b;
      unit ??= right?.unit ?? null;
    }
    if (!Number.isFinite(value)) continue;
    const scale = left?.scale ?? right?.scale ?? 1;
    const code = unit === null ? null : unit === "%" ? "%" : (CODES[unit] ?? null);
    const n = String(Number(value.toPrecision(12)));
    const word = scale === 1 ? null : (SCALE_WORDS.get(scale) ?? null);
    if (scale !== 1 && !word) continue;
    out.push(
      code === "%" ? `${n}%` : [n, code, word].filter((x): x is string => Boolean(x)).join(" ")
    );
  }
  return [...new Set(out)];
}
