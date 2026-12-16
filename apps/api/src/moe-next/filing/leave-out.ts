/**
 * Leaving a figure out of the report: one rule for a figure with no source (Joshua, 19 Oct, "remove it, and say so").
 * The smallest unit goes, and the filed line says what went:
 *
 *   - a sentence: the figure's clause when the sentence still reads without it, else the sentence;
 *   - a table row: the figure's cell when the row still has something in it, else the row.
 *
 * Code only, no model. A clause is what sits between two of ";", ", " before a lowercase word or a figure, or a spaced dash, or a
 * bracketed aside; a sentence that would be left without its subject (the figure sits in its first clause), or with
 * under three words, goes whole.
 */
import { defineNumber, defineTable, fill } from "../../moe-content/store.js";

export type LeftOutLevel = "clause" | "sentence" | "cell" | "row";

/**
 * One piece of a report left out: what size it was, and the text. `table`: a row's or cell's table, by its header
 * cells ("Item · Year 1 · Year 2"), so the filed line can name the table (23 Nov: a grant-outlay table went unnamed).
 */
export type LeftOut = { level: LeftOutLevel; text: string; table?: string };

/** A table's name for the filed line: its header row's cells, joined ("Item · Year 1 · Year 2"); "" when none. */
export function tableName(header: string): string {
  return header
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.replace(/\*\*/g, "").trim())
    .filter(Boolean)
    .join(" · ")
    .slice(0, 80);
}

/** A figure replaced by the cited source's own (RP-42). */
export type Replaced = { from: string; to: string };

export type Span = { start: number; end: number };

export type Removal = {
  level: LeftOutLevel;
  /** What to cut from the unit, in its own coordinates, in order and not overlapping. Whole unit for sentence and row. */
  ranges: Span[];
  /** How many pieces of `level` go: two clauses, three cells. */
  count: number;
};

const WORDS_NEEDED = 3;
// content/quickwins: a setting (setting:leave-out.words_needed); today's is the default.
const wordsNeeded = defineNumber("setting:leave-out.words_needed", WORDS_NEEDED);
/** Words a clause cannot end on: what is left would hang. */
const DANGLING = /\b(?:and|or|but|to|of|at|with|by|from|in|for|that|which|as|than|the|a|an)\s*$/i;
const TAIL = /(?:\s*\[\d{1,4}(?:\s*,\s*\d{1,4})*\])*[\s.!?"”’)*_]*$/;
const CITES = /\[\d{1,4}(?:\s*,\s*\d{1,4})*\]/g;

const whole = (unit: string, level: "sentence" | "row"): Removal => ({
  level,
  ranges: [{ start: 0, end: unit.length }],
  count: 1,
});

const wordCount = (s: string): number => (s.match(/\p{L}{2,}/gu) ?? []).length;

/** The text with the ranges cut out. */
export function cut(text: string, ranges: readonly Span[]): string {
  let out = "";
  let at = 0;
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, r.start);
    at = Math.max(at, r.end);
  }
  return out + text.slice(at);
}

/** Where a position in the unit lands once the ranges are cut; null when it sat inside one. */
export function remap(pos: number, ranges: readonly Span[]): number | null {
  let shift = 0;
  for (const r of ranges) {
    if (pos > r.start && pos < r.end) return null;
    if (pos >= r.end) shift += r.end - r.start;
  }
  return pos - shift;
}

interface Segment {
  /** Start including the separator before it. */
  from: number;
  /** Start of the clause's own words. */
  start: number;
  end: number;
}

/** The clauses of a sentence's body (no tail), and its bracketed asides (depth 0 only). */
function clauses(body: string): { segments: Segment[]; asides: Span[] } {
  const asides: Span[] = [];
  const cuts: { at: number; sepEnd: number }[] = [];
  let depth = 0;
  let asideFrom = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "[") {
      // A citation: skipped whole.
      const close = body.indexOf("]", i);
      if (close > 0 && /^\[\d{1,4}(?:\s*,\s*\d{1,4})*\]$/.test(body.slice(i, close + 1))) {
        i = close;
        continue;
      }
    }
    if (c === "(") {
      if (depth === 0) {
        // The space before the aside goes with it.
        asideFrom = i > 0 && body[i - 1] === " " ? i - 1 : i;
      }
      depth++;
      continue;
    }
    if (c === ")") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && asideFrom >= 0) {
        asides.push({ start: asideFrom, end: i + 1 });
        asideFrom = -1;
      }
      continue;
    }
    if (depth > 0) continue;
    if (c === ";" && body[i + 1] === " ") cuts.push({ at: i, sepEnd: i + 2 });
    else if (c === "," && body[i + 1] === " " && /[a-z0-9$€£₹]/.test(body[i + 2] ?? ""))
      cuts.push({ at: i, sepEnd: i + 2 });
    else if (c === " " && /^[–—-] /.test(body.slice(i + 1, i + 3)))
      cuts.push({ at: i, sepEnd: i + 3 });
  }
  const segments: Segment[] = [];
  let from = 0;
  let start = 0;
  for (const cutAt of cuts) {
    segments.push({ from, start, end: cutAt.at });
    from = cutAt.at;
    start = cutAt.sepEnd;
  }
  segments.push({ from, start, end: body.length });
  return { segments, asides };
}

/** The citations a text ends with, as a normalised string ("1,2"), else "". */
const endingCites = (text: string): string => {
  const m = /(?:\[\d{1,4}(?:\s*,\s*\d{1,4})*\]\s*)+$/.exec(text.trimEnd());
  return m ? (m[0].match(/\d{1,4}/g) ?? []).join(",") : "";
};

/**
 * What to cut from a sentence so the figures at `spans` are gone: their clauses, or the whole sentence.
 */
export function sentenceRemoval(unit: string, spans: readonly Span[]): Removal {
  const tailAt = TAIL.exec(unit)?.index ?? unit.length;
  const body = unit.slice(0, tailAt);
  const tail = unit.slice(tailAt);
  const { segments, asides } = clauses(body);
  const ranges: Span[] = [];
  const marked = new Set<number>();
  let asideCount = 0;
  for (const s of spans) {
    if (s.start >= tailAt) return whole(unit, "sentence");
    const aside = asides.find((a) => s.start >= a.start && s.start < a.end);
    if (aside) {
      // An aside that is the whole sentence is the sentence.
      if (!ranges.some((r) => r.start === aside.start)) {
        ranges.push(aside);
        asideCount++;
      }
      continue;
    }
    const k = segments.findIndex((g) => s.start >= g.start && s.start <= g.end);
    // The first clause is the sentence's subject: without it nothing reads.
    if (k <= 0) return whole(unit, "sentence");
    marked.add(k);
  }
  for (const k of marked) ranges.push({ start: segments[k]!.from, end: segments[k]!.end });
  const merged = mergeRanges(ranges);
  const left = cut(body, merged);
  // Citations the sentence ends with already stand at the end of what is left: the tail would say them twice.
  const tailCites = /^(?:\s*\[\d{1,4}(?:\s*,\s*\d{1,4})*\])+/.exec(tail);
  if (tailCites && endingCites(left) && endingCites(left) === endingCites(tailCites[0]))
    merged.push({ start: tailAt, end: tailAt + tailCites[0].length });
  const words = left.replace(CITES, "").replace(/\s+/g, " ").trim();
  if (wordCount(words) < wordsNeeded() || DANGLING.test(words)) return whole(unit, "sentence");
  return { level: "clause", ranges: mergeRanges(merged), count: asideCount + marked.size };
}

function mergeRanges(ranges: Span[]): Span[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** The cells of a table row: the span of each one's own text (between its pipes, trimmed). */
export function rowCells(row: string): Span[] {
  const pipes: number[] = [];
  for (let i = 0; i < row.length; i++) if (row[i] === "|" && row[i - 1] !== "\\") pipes.push(i);
  const cells: Span[] = [];
  const edges = [...(row.trimStart().startsWith("|") ? [] : [-1]), ...pipes];
  if (!row.trimEnd().endsWith("|")) edges.push(row.length);
  for (let i = 0; i + 1 < edges.length; i++) {
    let start = edges[i]! + 1;
    let end = edges[i + 1]!;
    while (start < end && /\s/.test(row[start]!)) start++;
    while (end > start && /\s/.test(row[end - 1]!)) end--;
    cells.push({ start, end });
  }
  return cells;
}

const hasContent = (s: string): boolean => /[\p{L}\p{N}]/u.test(s.replace(CITES, ""));

/** What to cut from a table row so the figures at `spans` are gone: their cells, or the whole row. */
export function rowRemoval(row: string, spans: readonly Span[]): Removal {
  const cells = rowCells(row);
  const gone = new Set<number>();
  for (const s of spans) {
    const k = cells.findIndex((c) => s.start >= c.start && s.start <= c.end);
    // The first cell names the row.
    if (k <= 0) return whole(row, "row");
    gone.add(k);
  }
  const rest = cells.some(
    (c, k) => k >= 1 && !gone.has(k) && hasContent(row.slice(c.start, c.end))
  );
  if (!rest) return whole(row, "row");
  return {
    level: "cell",
    ranges: [...gone].sort((a, b) => a - b).map((k) => cells[k]!),
    count: gone.size,
  };
}

/** What to cut from a unit (a sentence, or a table row) so the figures at `spans` are gone. */
export function removalOf(unit: string, kind: "prose" | "row", spans: readonly Span[]): Removal {
  return kind === "row" ? rowRemoval(unit, spans) : sentenceRemoval(unit, spans);
}

/** The text a removal takes out, for the log. */
export function removedText(unit: string, r: Removal): string {
  return r.ranges
    .map((x) => unit.slice(x.start, x.end))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

// --- content/quickwins: the filed line's words for what was left out (copy:leave-out.NOTE). Counts, plurals and the
// order of the parts stay code: code picks `<level>_one` or `<level>_many` and `its_figure` or `their_figures`. ---
const NOTE = defineTable("copy:leave-out.NOTE", {
  sentence_one: "sentence",
  sentence_many: "sentences",
  clause_one: "phrase",
  clause_many: "phrases",
  row_one: "table row",
  row_many: "table rows",
  cell_one: "table cell",
  cell_many: "table cells",
  its_figure: "its figure",
  their_figures: "their figures",
  list_last: "{{rest}} and {{last}}",
  note: "I left out {{list}}: {{whose}} had no source.",
  what: "What went: {{items}}.",
  // T12: table rows are never left out; one whose figure no cited source shows goes in as written, and is named.
  kept_note: "I kept {{list}} from the answer as written; the sources cited don't show {{whose}}.",
  kept_what: "Check {{items}}.",
  // T12: rows of the answer's tables the rewrite or a check had dropped, put back by code.
  restored_note: "I put back {{list}} of the answer's tables that the rewrite had left out.",
  table: "the table {{table}}",
  more: "{{n}} more",
});

/**
 * The filed line's words for what was left out: "I left out 1 sentence: its figure had no source." Empty when nothing
 * was. Plain words only.
 */
export function leftOutNote(left: readonly LeftOut[]): string {
  if (!left.length) return "";
  const w = NOTE();
  const count = new Map<LeftOutLevel, number>();
  for (const l of left) count.set(l.level, (count.get(l.level) ?? 0) + 1);
  const parts = (["sentence", "clause", "row", "cell"] as const)
    .filter((l) => count.has(l))
    .map((l) => `${count.get(l)} ${w[`${l}_${count.get(l) === 1 ? "one" : "many"}`]}`);
  const list =
    parts.length > 1
      ? fill(w.list_last, { rest: parts.slice(0, -1).join(", "), last: parts[parts.length - 1]! })
      : parts[0]!;
  const note = fill(w.note, { list, whose: left.length === 1 ? w.its_figure : w.their_figures });
  const named = leftOutNames(left);
  return named ? `${note} ${named}` : note;
}

/** The most pieces the filed line names one by one; the rest are counted. */
const NAMED_MAX = 3;

/**
 * What was left out, named (23 Nov: "never silently"): each table whose rows or cells went, by its header, and each
 * sentence or phrase in quotes, cut short. "" when nothing names itself. The filed line keeps 300 characters, so a
 * long list ends on how many more there were.
 */
/**
 * T12: the filed line's words for table rows kept as written though no cited source shows their figure: "I kept 1
 * table row from the answer as written; the sources cited don't show its figure. Check the table “Year · Units”."
 * Empty when there are none.
 */
export function keptNote(kept: readonly LeftOut[]): string {
  if (!kept.length) return "";
  const w = NOTE();
  const n = kept.length;
  const note = fill(w.kept_note, {
    list: `${n} ${w[n === 1 ? "row_one" : "row_many"]}`,
    whose: n === 1 ? w.its_figure : w.their_figures,
  });
  const named = leftOutNames(kept, "kept_what");
  return named ? `${note} ${named}` : note;
}

/**
 * T12: the filed line's words for the answer's table rows code put back (guards.ts restoreAnswerRows): "I put back 1
 * table row of the answer's tables that the rewrite had left out." Never silent. Empty when there are none.
 */
export function restoredNote(rows: readonly string[]): string {
  if (!rows.length) return "";
  const w = NOTE();
  return fill(w.restored_note, {
    list: `${rows.length} ${w[rows.length === 1 ? "row_one" : "row_many"]}`,
  });
}

/**
 * A piece of Markdown as the analyst reads it, for quoting in the filed line: a link's words without its address,
 * emphasis and code marks out ("**Europe** grew" → "Europe grew"). A cut can leave one mark of a pair behind, so every
 * "*" and "`" goes; "_" only around words, never inside one ("net_sales").
 */
export function plainInline(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]+/g, "")
    .replace(/(^|[^\p{L}\p{N}_])_{1,2}(?=\S)(.*?\S)_{1,2}(?![\p{L}\p{N}_])/gu, "$1$2");
}

export function leftOutNames(
  left: readonly LeftOut[],
  /** The words the list goes in: what went (the default), or what to check (keptNote). */
  words: "what" | "kept_what" = "what"
): string {
  const w = NOTE();
  const items: string[] = [];
  const seen = new Set<string>();
  for (const l of left) {
    const text = plainInline(l.text)
      .trim()
      .replace(/^[\s,;:–—-]+/, "")
      .replace(/[\s.;:,]+$/, "");
    const item = l.table
      ? fill(w.table, { table: `“${l.table}”` })
      : text
        ? `“${text.length > 50 ? `${text.slice(0, 49).trimEnd()}…` : text}”`
        : "";
    if (!item || seen.has(item)) continue;
    seen.add(item);
    items.push(item);
  }
  if (!items.length) return "";
  const shown = items.slice(0, NAMED_MAX);
  if (items.length > NAMED_MAX) shown.push(fill(w.more, { n: String(items.length - NAMED_MAX) }));
  return fill(w[words], { items: shown.join("; ") });
}

/** The filed line's words for a figure replaced by the source's own: "I used the source's figure for 2 figures." */
export function replacedNote(replaced: readonly Replaced[]): string {
  if (!replaced.length) return "";
  if (replaced.length === 1) {
    const r = replaced[0]!;
    return `I used the source's own figure, ${r.to}, in place of ${r.from}.`;
  }
  return `I used the source's own figure in place of ${replaced.length} figures the source gives differently.`;
}
