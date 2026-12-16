/**
 * The deck's fact sheet (fact-library stage 1, latency pass, 10 Dec; contract in ops/notes outbox/fact-library.md §3).
 *
 * Built once per deck by code, before the plan, from the facts the deck already reads (no model call): one row per
 * quantity the deck may show, each with what it counts, its period, its source and how sure it is. Restatements of a
 * figure (the same value, unit and scale for the same thing) resolve to one row; two sources' different values for the
 * same quantity are rivals, and code keeps one by a fixed rule (rivalRule). The planner reads the sheet's rows, each
 * writer only the rows its plan row names and their passages, and a slide's words are checked against it at save
 * (factCheck): what code proves from refs is refused, what reads the words' meaning is flagged for the fix round.
 *
 * The sheet belongs to its deck only (CTO, 10 Dec: the deck's sheet and the workspace's memory are separate services):
 * built at Make, frozen with the deck, stored content-addressed under its workspace (sheetPath) and named by its kit
 * (KitCheck.sheet.file). Nothing reads a sheet across decks; FactRow.key is kept, harmless. No migration.
 */
import { createHash } from "node:crypto";
import { readFigures } from "@simplesurface/shared/figures";
import { fill } from "../moe-content/store.js";
import { inHeading, type FactFigure, type FactItem, type Facts } from "../slide-maker/facts.js";
import type { SentenceCheck } from "./assemble.js";
import { PROCESS_NOTE } from "./hints.js";
import { checkLines, pageLines, planLines } from "./words.js";

/** What a figure counts, by code from its unit and its words. */
export type FactKind = "count" | "money" | "share" | "rate" | "ratio" | "change" | "other";

/**
 * How sure the deck is of a row. checked: an analyst's file (its own source) states it; cited: its source cites it;
 * own: Moe's own material with no citation.
 */
export type FactConfidence = "checked" | "cited" | "own";

export type FactRow = {
  /** "f7": deck-stable, in outline order of first use. */
  id: string;
  /** Stable across decks (stage 2): sha1 of its source's key, its passage, value, unit and period. */
  key: string;
  /** The figure ref it locks ("A1:n4"): slides show it as that ref's token. */
  ref: string;
  /** Other refs with the same value, unit and scale for the same thing (restatements): all are this row. */
  same: string[];
  value: number;
  unit: string | null;
  scale: number;
  /** As its source writes it. */
  written: string;
  /** What it counts, by code: its table row and column, or the words after it in its sentence. */
  label: string;
  kind: FactKind;
  /** The period it is for, or null. */
  period: string | null;
  /** The newest published date of the citations it carries, or null. */
  asOf: string | null;
  source: { id: string; cites: number[] };
  /** Its sentence, or its table row and column. */
  passage: string;
  confidence: FactConfidence;
};

/** Two sources' values for one quantity: the row kept and why (rivalRule), and the rows dropped. */
export type Rival = {
  kept: string;
  dropped: string[];
  why: "stated" | "confidence" | "newer" | "first";
  /** Other rows the deck states too (two titles, or its answer and a title): kept, never worked with `kept`. */
  also?: string[];
};

export type FactSheet = {
  v: 1;
  rows: FactRow[];
  rivals: Rival[];
  /** How many passages of its rows' sources hold a sentence that reads as a process note (counted, never cut). */
  notes: number;
};

/** Where a deck's sheet is stored: under its workspace, named by the sha of its own bytes (sheetFile). */
export const sheetPath = (workspaceId: string, sheetSha: string): string =>
  `workspaces/${workspaceId}/facts/sheet-${sheetSha}.json`;

/** A sheet's bytes as stored, and their sha, which names it (its kit records the sha: KitCheck.sheet.file). */
export function sheetFile(sheet: FactSheet): { sha: string; bytes: Buffer } {
  const bytes = Buffer.from(JSON.stringify(sheet));
  return { sha: createHash("sha256").update(bytes).digest("hex"), bytes };
}

/** The job record's line for each rival dropped (contract 3.4): kept and dropped, as refs and as written, and why. */
export function rivalsRecord(sheet: FactSheet): {
  kept: string;
  written: string;
  dropped: { ref: string; written: string }[];
  why: Rival["why"];
  also?: { ref: string; written: string }[];
}[] {
  const byId = new Map(sheet.rows.map((r) => [r.id, r]));
  const as = (id: string) => ({ ref: byId.get(id)!.ref, written: byId.get(id)!.written });
  return sheet.rivals.map((v) => ({
    kept: byId.get(v.kept)!.ref,
    written: byId.get(v.kept)!.written,
    dropped: v.dropped.map(as),
    why: v.why,
    ...(v.also?.length ? { also: v.also.map(as) } : {}),
  }));
}

/* ── Reading a figure: what it counts ─────────────────────────────── */

const STOP = new Set(
  "a an the of in on at by for from to with and or than as is are was were be its it their this that these those about around roughly nearly almost over under some per cent percent each every".split(
    " "
  )
);

/** Content words of a label (lower case, no stop words, no figures). */
export const labelWords = (s: string): string[] =>
  (s.toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) ?? []).filter((w) => w.length > 2 && !STOP.has(w));

/** A figure's sentence as plain words (no bold marks, no links, no citation marks). */
const plainSentence = (s: string): string =>
  s
    .replace(/\*\*|__|`/g, "")
    .replace(/\[\[?(\d+(?:\s*,\s*\d+)*)\]\]?(?:\([^)]*\))?/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Where a figure's written form stands in a sentence as a figure of its own (never "45%" inside "145%"). */
function figureAt(s: string, written: string): number {
  const esc = written.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d.,])${esc}(?!\\d)`).exec(s)?.index ?? -1;
}

const CONJUNCTION = /^(?:and|or|but|while|whereas|versus|vs|against|compared)$/i;

/** The words right after a figure in its sentence, up to a clause break or another figure: what it counts. */
function wordsAfter(sentence: string, written: string): string {
  const s = plainSentence(sentence);
  const at = figureAt(s, written);
  if (at < 0) return "";
  const tail = s.slice(at + written.length).split(/[.,;:()—–[\]|]|\s-\s/)[0] ?? "";
  const out: string[] = [];
  for (const w of tail.trim().split(/\s+/)) {
    // A conjunction starts the next claim ("cost £450m and saved households £120m": £450m is no saving).
    if (!w || /\d/.test(w) || CONJUNCTION.test(w)) break;
    if (STOP.has(w.toLowerCase())) {
      if (out.length) break;
      continue;
    }
    out.push(w);
    if (out.length >= 4) break;
  }
  return out.join(" ");
}

/** The few words right before a figure in its sentence. */
function wordsBefore(sentence: string, written: string, n = 4): string {
  const s = plainSentence(sentence);
  const at = figureAt(s, written);
  if (at < 0) return "";
  return s.slice(0, at).trim().split(/\s+/).slice(-n).join(" ");
}

const isTable = (f: Pick<FactFigure, "itemId">) => /\.t\d+$/.test(f.itemId);

/** What a figure counts, by code: its table row and column, else the words after it (else before it). */
export function labelOf(f: FactFigure): string {
  if (isTable(f)) return f.context.replace(/\s+/g, " ").trim();
  return wordsAfter(f.sentence, f.written) || wordsBefore(f.sentence, f.written);
}

const CHANGE_WORDS =
  /\b(?:growth|grew|grow|growing|increase[ds]?|rise|rose|risen|(?<!\bma(?:de|kes?|king)\s)up|fall|fell|fallen|down|decline[ds]?|drop(?:ped)?|cagr|yoy|change[ds]?|expansion|deterioration|cut|cuts|gain|loss|higher|lower|above|below|more(?!\s+than)|less(?!\s+than))\b/i;
const RATE_WORDS = /^(?:per|a|each)\b|\/|\bper\b/i;
const CURRENCY = /^(?:[$€£¥₹]|[A-Z]{3})$/;

/** What kind of quantity a figure is, by code from its unit and its words. */
export function kindOf(
  f: Pick<FactFigure, "unit" | "sentence" | "written" | "itemId" | "context">
): FactKind {
  const label = isTable(f) ? f.context : wordsAfter(f.sentence, f.written);
  const near = `${wordsBefore(f.sentence, f.written)} ${label}`;
  if (f.unit === "pp") return "change";
  if (f.unit === "x") return "ratio";
  if (f.unit === "%") return CHANGE_WORDS.test(near) ? "change" : "share";
  if (f.unit && CURRENCY.test(f.unit)) return RATE_WORDS.test(label) ? "rate" : "money";
  if (!f.unit) return RATE_WORDS.test(label) ? "rate" : "count";
  return "other";
}

/** A row's kind word, when its words name one: what a slide may not call it something else. */
const KIND_WORDS: readonly [string, RegExp][] = [
  ["saving", /\bsav(?:ing|ings|ed|es)\b/i],
  ["cost", /\b(?:cost|costs|costing|costed|spend|spending|expenditure)\b/i],
  ["revenue", /\b(?:revenue|revenues|sales|turnover)\b/i],
  ["profit", /\b(?:profit|profits|margin|earnings)\b/i],
];
const kindWordsIn = (s: string): Set<string> =>
  new Set(KIND_WORDS.filter(([, re]) => re.test(s)).map(([k]) => k));

/* ── Building the sheet ─────────────────────────────────────────── */

const sameValue = (a: number, b: number) =>
  a === b || Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-6;

/** Words naming who or what (a capitalised word past the first, an acronym): two labels naming different ones differ. */
const namesIn = (label: string): Set<string> =>
  new Set(
    (label.match(/\b[A-Z][\p{L}&'’-]*/gu) ?? [])
      .slice(label.match(/^\s*[A-Z]/) ? 1 : 0)
      .map((w) => w.toLowerCase())
  );

/** Two figures that say the same thing: one value, unit and scale, a period that agrees, labels that share a word. */
function restates(a: FactFigure, b: FactFigure): boolean {
  if (!sameValue(a.value, b.value) || a.unit !== b.unit || a.scale !== b.scale) return false;
  if (a.period && b.period && a.period !== b.period) return false;
  const wa = new Set(labelWords(labelOf(a)));
  return labelWords(labelOf(b)).some((w) => wa.has(w));
}

/**
 * Two rows that are rivals: the same kind, unit and scale, the same stated period, different sources, labels for the
 * same thing (they share a word and name no different who or what), and values that differ by more than rounding but
 * by no more than a quarter (beyond that, they count different things). Conservative by design: a false rival leaves a
 * true figure off its writer's rows and flags it at save.
 */
function rivals(a: FactRow, b: FactRow, fa: FactFigure, fb: FactFigure): boolean {
  if (a.kind !== b.kind || a.unit !== b.unit || a.scale !== b.scale) return false;
  if (!a.period || a.period !== b.period || a.source.id === b.source.id) return false;
  if (sameValue(a.value, b.value) || !a.value) return false;
  const gap = Math.abs(a.value - b.value) / Math.max(Math.abs(a.value), Math.abs(b.value));
  if (gap > 0.25 || inRange(fa, b.value) || inRange(fb, a.value)) return false;
  // What each counts, past its verbs and generic words: one label's words all within the other's ("installations"
  // within "installations"; never "exports" against "imports", or "heat pump installations" against "boiler
  // installations").
  const [sa, sb] = [subjectWords(a.label), subjectWords(b.label)].sort(
    (x, y) => x.length - y.length
  );
  if (!sa!.length || !sa!.every((w) => sb!.includes(w))) return false;
  const na = namesIn(a.label);
  const nb = namesIn(b.label);
  return ![...na].some((n) => !nb.has(n)) && ![...nb].some((n) => !na.has(n));
}

/** Words that say how a figure moved or was got, never what it counts. */
const GENERIC = new Set(
  "reached reach reaches rose rise rises risen fell fall falls fallen grew grow grows grown increased increase increases decreased decrease decreases totalled totaled total totals stood stands counted count recorded record records hit hits estimated estimate estimates expected expects forecast projected around approximately more less than million billion thousand year years annual annually per cent percent made make makes".split(
    " "
  )
);
/** What a label counts: its content words past the generic ones. */
const subjectWords = (label: string): string[] => [
  ...new Set(labelWords(label).filter((w) => !GENERIC.has(w))),
];

/** A range figure ("₹4,500–5,000 crore") that holds the other's value is no rival of it. */
const inRange = (f: FactFigure, v: number): boolean => {
  const r = readFigures(f.written, { every: true });
  if (r.length < 2) return false;
  const lo = Math.min(...r.map((x) => x.value)) * f.scale;
  const hi = Math.max(...r.map((x) => x.value)) * f.scale;
  return v * f.scale >= lo && v * f.scale <= hi;
};

const RANK: Record<FactConfidence, number> = { checked: 2, cited: 1, own: 0 };

/** The rival rule (contract 3.4): the value the deck's answer or a signed title states, else the surer, the newer, the first. */
function keptOf(
  group: FactRow[],
  stated: ReadonlySet<string>
): { kept: FactRow; why: Rival["why"] } {
  const said = group.filter((r) => [r.ref, ...r.same].some((x) => stated.has(x)));
  if (said.length === 1) return { kept: said[0]!, why: "stated" };
  const pool = said.length ? said : group;
  const top = Math.max(...pool.map((r) => RANK[r.confidence]));
  const sure = pool.filter((r) => RANK[r.confidence] === top);
  if (sure.length === 1 && sure.length < pool.length) return { kept: sure[0]!, why: "confidence" };
  const dated = sure.filter((r) => r.asOf);
  const newest = dated.length ? dated.reduce((a, b) => (b.asOf! > a.asOf! ? b : a)) : null;
  if (newest && sure.filter((r) => r.asOf === newest.asOf).length === 1 && dated.length > 1)
    return { kept: newest, why: "newer" };
  return { kept: sure[0]!, why: "first" };
}

/** Where a row's source is, for its stable key: its citations' addresses, else the source's title. */
function sourceKey(f: FactFigure, facts: Facts): string {
  const urls = f.cites.map(
    (n) => facts.citationUrls?.get(n) ?? facts.citations.get(n) ?? String(n)
  );
  return urls.length
    ? [...new Set(urls)].sort().join(" ")
    : (facts.sources.find((s) => s.id === f.sourceId)?.title ?? f.sourceId);
}

/**
 * The deck's fact sheet, built once by code before the plan: every figure of the sources the outline's rows draw on,
 * in outline order (a heading's figure is no row: no scope reads it), restatements folded into one row, rivals resolved
 * by the rule. `stated`: the refs the deck's answer and the approved outline's titles state: one wins its rivalry; where
 * the deck states two rivals, neither is dropped (code never drops the deck's own words).
 */
export function buildSheet(
  facts: Facts,
  rows: readonly { sources: readonly string[] }[],
  stated: ReadonlySet<string> = new Set()
): FactSheet {
  const order: FactFigure[] = [];
  const seen = new Set<string>();
  for (const row of rows)
    for (const id of row.sources)
      for (const f of facts.figures.values())
        if (f.sourceId === id && !seen.has(f.key) && !inHeading(f)) {
          seen.add(f.key);
          order.push(f);
        }
  const out: FactRow[] = [];
  const figureOf = new Map<string, FactFigure>();
  for (const f of order) {
    const into = out.find((r) => restates(figureOf.get(r.ref)!, f));
    if (into) {
      into.same.push(f.key);
      continue;
    }
    const primary = facts.sources.find((s) => s.id === f.sourceId)?.primary;
    const dates = f.cites.map((n) => facts.citationDates?.get(n)).filter((d): d is string => !!d);
    const passage = f.context.replace(/\s+/g, " ").trim();
    figureOf.set(f.key, f);
    out.push({
      id: `f${out.length + 1}`,
      key: createHash("sha1")
        .update(
          JSON.stringify([sourceKey(f, facts), passage.toLowerCase(), f.value, f.unit, f.period])
        )
        .digest("hex"),
      ref: f.key,
      same: [],
      value: f.value,
      unit: f.unit,
      scale: f.scale,
      written: f.written,
      label: labelOf(f),
      kind: kindOf(f),
      period: f.period,
      asOf: dates.length ? dates.sort().at(-1)! : null,
      source: { id: f.sourceId, cites: [...f.cites] },
      passage,
      // How sure, from where the figure comes from alone: never from what its words read as (CTO, 10 Dec).
      confidence: primary ? "checked" : f.cites.length ? "cited" : "own",
    });
  }
  // Rivals: each row's group of rivals (rows that rival it), resolved once, in outline order.
  const out2: Rival[] = [];
  const done = new Set<string>();
  for (const r of out) {
    if (done.has(r.id)) continue;
    const group = [
      r,
      ...out.filter(
        (o) =>
          o !== r && !done.has(o.id) && rivals(r, o, figureOf.get(r.ref)!, figureOf.get(o.ref)!)
      ),
    ];
    if (group.length < 2) continue;
    for (const g of group) done.add(g.id);
    // The deck states more than one of them (its answer and a title, or two titles): each it states is kept, as its
    // source states it, and never worked out against another (fact check); the others are dropped as ever.
    const said = group.filter((g) => [g.ref, ...g.same].some((x) => stated.has(x)));
    const { kept, why } = keptOf(group, stated);
    const also = said.length > 1 ? said.filter((g) => g !== kept) : [];
    out2.push({
      kept: kept.id,
      dropped: group.filter((g) => g !== kept && !also.includes(g)).map((g) => g.id),
      why: also.length ? "stated" : why,
      ...(also.length ? { also: also.map((g) => g.id) } : {}),
    });
  }
  return { v: 1, rows: out, rivals: out2, notes: countNotes(facts, rows) };
}

/** How many passages of the rows' sources hold a sentence that reads as a process note (a count, nothing cut). */
function countNotes(facts: Facts, rows: readonly { sources: readonly string[] }[]): number {
  const ids = new Set(rows.flatMap((r) => r.sources));
  return facts.items.filter((it) => ids.has(it.sourceId) && hasNoteSentence(it.text)).length;
}

/** The refs a sheet holds (every row's, restatements included) and its dropped rivals' refs → the kept row's ref. */
export function sheetIndex(sheet: FactSheet): {
  rowOf: Map<string, FactRow>;
  dropped: Map<string, string>;
  /** Each quantity the deck states at two values (Rival.also): its kept rows' refs, never worked together. */
  together: string[][];
} {
  const byId = new Map(sheet.rows.map((r) => [r.id, r]));
  const dropped = new Map<string, string>();
  for (const v of sheet.rivals)
    for (const id of v.dropped) {
      const d = byId.get(id)!;
      for (const ref of [d.ref, ...d.same]) dropped.set(ref, byId.get(v.kept)!.ref);
    }
  const rowOf = new Map<string, FactRow>();
  for (const r of sheet.rows)
    for (const ref of [r.ref, ...r.same]) if (!dropped.has(ref)) rowOf.set(ref, r);
  const together = sheet.rivals
    .filter((v) => v.also?.length)
    .map((v) => [v.kept, ...v.also!].flatMap((id) => [byId.get(id)!.ref, ...byId.get(id)!.same]));
  return { rowOf, dropped, together };
}

/* ── What the planner and the writers read ───────────────────────── */

/** A row as one line: its token, as written, what it counts, its period, its source and how sure. */
export function sheetLine(r: FactRow): string {
  return fill(pageLines().sheet_row, {
    token: `{${r.ref}}`,
    written: r.written,
    label: r.label || "-",
    period: r.period ?? "-",
    source: r.source.id,
    confidence: r.confidence,
  });
}

/** The planner's facts (contract 3.3): every row the deck may show, one line each, in outline order. */
export function planSheetBlock(sheet: FactSheet): string {
  const { rowOf } = sheetIndex(sheet);
  const kept = sheet.rows.filter((r) => rowOf.get(r.ref) === r);
  return [planLines().sheet, ...kept.map(sheetLine)].join("\n");
}

/** Whether a passage holds a sentence that reads as a process note (counted on the sheet; the passage goes whole). */
function hasNoteSentence(text: string): boolean {
  return (
    PROCESS_NOTE().test(text) &&
    text.split(/(?<=[.!?])\s+/).some((s) => PROCESS_NOTE().test(plainSentence(s)))
  );
}

/**
 * What one slide's writer reads of the facts (contract 3.3): the sheet's rows its plan row names (a restatement or a
 * dropped rival named by its own ref reads as its row), and the passages that hold them, each once, with every passage
 * of its sources that holds no figure (its words). A plan row naming no figure reads all its sources' passages, as
 * before. Each passage goes whole.
 */
export function slideFacts(
  facts: Facts,
  sheet: FactSheet,
  sources: readonly string[],
  refs: readonly string[]
): { rows: FactRow[]; items: FactItem[] } {
  const { rowOf, dropped } = sheetIndex(sheet);
  const rows: FactRow[] = [];
  for (const ref of refs) {
    // A dropped rival reads as the row kept, where the slide may cite that row's source; else as nothing.
    const kept = dropped.get(ref);
    const r = rowOf.get(kept ?? ref);
    if (r && (!kept || sources.includes(r.source.id)) && !rows.includes(r)) rows.push(r);
  }
  const wanted = new Set(rows.flatMap((r) => [r.ref, ...r.same]));
  const own = facts.items.filter((it) => sources.includes(it.sourceId));
  // A plan row naming no figure reads every passage of its sources, as before; never one whose figures are all dropped.
  const items = (
    refs.length ? own.filter((it) => !it.refs.length || it.refs.some((x) => wanted.has(x))) : own
  ).filter((it) => !it.refs.length || !it.refs.every((x) => dropped.has(x)));
  return { rows, items };
}

/* ── The check at save ───────────────────────────────────────────── */

/** Numbers written in words that state a figure ("fivefold", "five times", "eighty per cent", "two thirds"). */
const WORD_N: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
};
// Longest first, so "eighty" is never read as "eight".
const N = Object.keys(WORD_N)
  .sort((a, z) => z.length - a.length)
  .join("|");
/**
 * A number in words that states a figure (review of the fact-library PR: never a count of times or a span of
 * quarters). A multiple: "rose fivefold", "a fivefold rise", "three times the", "five times as"; a per cent: "eighty
 * per cent"; a fraction of a whole: "two thirds", "one fifth", "three quarters of" (not "of 2024", not "third-party").
 */
const FOLD = new RegExp(
  String.raw`\b(?:rose|grew|increased|expanded|jumped|climbed|multiplied|risen|grown|up)\s+(?:(?:nearly|almost|about|around|roughly|more\s+than|over|some)\s+)?(${N})[\s-]?fold\b|\b(${N})[\s-]?fold\s+(?:increase|rise|growth|expansion|jump|gain|higher|more|larger|since)\b`,
  "gi"
);
const TIMES = new RegExp(
  String.raw`\b(${N})[\s-]+times\s+(?:the|as|more|higher|larger|bigger|greater|faster|over|that|what|its|their)\b`,
  "gi"
);
const PER_CENT = new RegExp(String.raw`\b(${N})(?:[\s-]+(${N}))?[\s-]+per[\s-]?cent\b`, "gi");
const FRACTION_WORDS = new RegExp(
  String.raw`(?<!\b(?:first|last|past|next|final)\s+)\b(?:(one|two|three|four)[\s-]+(third|fifth)s?\b(?!-)|(one|three)[\s-]+(quarter)s?\s+of\s+(?!(?:the\s+)?(?:(?:19|20)\d\d|FY\s?\d+|year|this|last|next|fiscal|financial|a\s+(?:million|billion))\b))`,
  "gi"
);
const FRACTION: Record<string, number> = { third: 3, quarter: 4, fifth: 5 };
const TOP: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };

/** Each number a sentence states in words, as a value and a unit ("x" for a multiple, "%" for a share). */
export function wordFigures(text: string): { said: string; value: number; unit: "x" | "%" }[] {
  const w = (s: string | undefined) => WORD_N[(s ?? "").toLowerCase()] ?? 0;
  const out: { at: number; said: string; value: number; unit: "x" | "%" }[] = [];
  for (const m of text.matchAll(FOLD))
    out.push({ at: m.index, said: m[0], value: w(m[1] ?? m[2]), unit: "x" });
  for (const m of text.matchAll(TIMES))
    out.push({ at: m.index, said: m[0], value: w(m[1]), unit: "x" });
  for (const m of text.matchAll(PER_CENT))
    out.push({ at: m.index, said: m[0], value: w(m[1]) + w(m[2]), unit: "%" });
  for (const m of text.matchAll(FRACTION_WORDS)) {
    const top = TOP[(m[1] ?? m[3])!.toLowerCase()]!;
    const part = FRACTION[(m[2] ?? m[4])!.toLowerCase()]!;
    out.push({ at: m.index, said: m[0].trim(), value: (top / part) * 100, unit: "%" });
  }
  return out.sort((x, y) => x.at - y.at).map(({ at: _at, ...x }) => x);
}

/** A clause break, a conjunction or another figure: where a figure's own words stop. */
const CLAUSE_STOP = /[,;:.()—–]|\{|\b(?:and|or|but|while|whereas|versus|vs|against|compared)\b/i;

/** The words that are a figure's own in its sentence: up to three each side, within its clause, no other figure. */
function ownClause(text: string, start: number, end: number): string {
  const after = text.slice(end).split(CLAUSE_STOP)[0] ?? "";
  const before = text.slice(0, start).split(new RegExp(CLAUSE_STOP.source, "gi")).at(-1) ?? "";
  const take = (s: string, from: "start" | "end") => {
    const ws = s.trim().split(/\s+/).filter(Boolean);
    return (from === "start" ? ws.slice(0, 3) : ws.slice(-3)).join(" ");
  };
  return `${take(before, "end")} ${take(after, "start")}`;
}

/** A figure's own words where its source states it: its table row and column, or its clause in its sentence. */
function sourceClause(f: FactFigure): string {
  if (isTable(f)) return f.context;
  const s = plainSentence(f.sentence);
  const at = figureAt(s, f.written);
  return at < 0 ? labelOf(f) : ownClause(s, at, at + f.written.length);
}

/** The values a sentence's figures stand for: each row's, and each worked figure code would compute. */
function valuesOf(
  figures: Parameters<SentenceCheck>[0]["figures"],
  row: (ref: string) => FactRow | undefined
): { value: number; unit: string | null }[] {
  const out: { value: number; unit: string | null }[] = [];
  for (const f of figures) {
    const rs = f.refs.map(row);
    if (!f.op) {
      for (const r of rs) if (r) out.push({ value: r.value, unit: r.unit });
      continue;
    }
    const [a, b] = rs;
    if (!a || !b || !b.value) continue;
    const q = (a.value * a.scale) / (b.value * b.scale);
    if (f.op === "ratio") out.push({ value: q, unit: "x" });
    if (f.op === "growth") out.push({ value: (q - 1) * 100, unit: "%" }, { value: q, unit: "x" });
    if (f.op === "share") out.push({ value: q * 100, unit: "%" });
    if (f.op === "pp") out.push({ value: a.value - b.value, unit: "%" });
  }
  return out;
}

/** Whether a worked figure's operands are in one unit (contract 3.3, check 2): code proves it from the rows. */
function workedOneUnit(op: string, rows: readonly FactRow[]): boolean {
  if (rows.length < 2) return true;
  const [a, ...rest] = rows;
  if (op === "pp") return rows.every((r) => r.unit === "%");
  return rest.every((r) => r.unit === a!.unit);
}

/** Whether they are one kind of quantity too, as their words read (kindOf): a flag, never a drop. */
function workedOneKind(op: string, rows: readonly FactRow[]): boolean {
  const [a, ...rest] = rows;
  // Per cents are one family (a share at one date and its rise at the next read as share and change by their words).
  return rest.every((r) => r.kind === a!.kind || op === "share" || a!.unit === "%");
}

/**
 * The check a slide's sentences are held to against the deck's sheet (contract 3.3). What code proves from refs and units
 * fails the sentence: a heading's figure, a worked figure over rows in different units. What rests on reading words is a
 * flag (soft, CTO 10 Dec: "an English-meaning regex is a warning, never a hard drop"): a dropped rival (naming the row
 * kept) and a worked figure over two values the deck states for one quantity (which figures are rivals is read from their
 * labels), a worked figure over two kinds of quantity, a figure called a kind (saving, cost, revenue, profit) its
 * source's words do not say, and a number in words no figure stands for.
 * Built from the facts and the sheet's dropped rivals alone, so a deck's redraw holds its pages to the same check.
 */
export function factCheck(
  facts: Facts,
  dropped: ReadonlyMap<string, string>,
  /** sheetIndex `together`: two values the deck states for one quantity, never worked together. */
  together: readonly (readonly string[])[] = []
): SentenceCheck {
  const w = checkLines();
  const rows = new Map<string, FactRow>();
  /** A ref's row; a dropped rival's only `withDropped` (its unit is still read: a refusal never hides behind a flag). */
  const row = (ref: string, withDropped = false): FactRow | undefined => {
    const f = facts.figures.get(ref);
    if (!f || inHeading(f) || (dropped.has(ref) && !withDropped)) return undefined;
    let r = rows.get(ref);
    if (!r) {
      r = {
        id: ref,
        key: ref,
        ref,
        same: [],
        value: f.value,
        unit: f.unit,
        scale: f.scale,
        written: f.written,
        label: labelOf(f),
        kind: kindOf(f),
        period: f.period,
        asOf: null,
        source: { id: f.sourceId, cites: f.cites },
        passage: f.context,
        confidence: "own",
      };
      rows.set(ref, r);
    }
    return r;
  };
  return ({ text, where, figures }) => {
    const out: { text: string; soft?: "check" }[] = [];
    const hard = (t: string) => out.push({ text: t });
    const flag = (t: string) => out.push({ text: t, soft: "check" });
    const words = text.replace(/\{[^{}]*\}/g, " ");
    for (const f of figures) {
      for (const ref of f.refs) {
        const kept = dropped.get(ref);
        const fig = facts.figures.get(ref);
        if (kept && fig)
          flag(
            fill(w.sheet_rival, {
              where,
              ref,
              written: fig.written,
              kept: facts.figures.get(kept)?.written ?? kept,
              own: kept,
            })
          );
        else if (fig && inHeading(fig))
          hard(fill(w.sheet_none, { where, ref, written: fig.written }));
      }
      if (f.op) {
        const rs = f.refs.map((x) => row(x, true)).filter((r): r is FactRow => !!r);
        const whole = rs.length === f.refs.length && rs.length > 1;
        const worked = () =>
          fill(w.sheet_worked, {
            where,
            op: f.op!,
            figures: rs.map((r) => `${r.written} (${r.kind})`).join(", "),
          });
        // Units are proved by code, so they refuse first, whatever else is flagged on the same token.
        if (whole && !workedOneUnit(f.op, rs)) hard(worked());
        else if (together.some((g) => new Set(f.refs.filter((x) => g.includes(x))).size > 1))
          flag(
            fill(w.sheet_two, {
              where,
              op: f.op,
              figures: f.refs.map((x) => facts.figures.get(x)?.written ?? x).join(", "),
            })
          );
        else if (whole && !f.refs.some((x) => dropped.has(x)) && !workedOneKind(f.op, rs))
          flag(worked());
      }
    }
    // A kind word right by a figure that its row's own words do not say ("{A1:n4} in savings" for a total).
    for (const m of text.matchAll(/\{([A-Za-z]\d+:n\d+)\}/g)) {
      const r = row(m[1]!);
      if (!r) continue;
      const said = kindWordsIn(ownClause(text, m.index, m.index + m[0].length));
      // What its source calls it: its table row's label, or the words after it up to a conjunction, and its own clause
      // there (three words each side); never the words further before it, which may be another clause's or another
      // figure's ("saved £120m, spending £450m", "revenue fell because households saved £120m"). The check flags
      // only on words right by the figure: it may miss ("Total public spending last year was £450m"), never guess.
      const src = facts.figures.get(r.ref)!;
      const label = isTable(src) ? r.label : wordsAfter(src.sentence, src.written);
      const own = kindWordsIn(`${label} ${sourceClause(src)}`);
      const other = [...said].filter((k) => !own.has(k));
      if (other.length && own.size)
        flag(
          fill(w.sheet_kind, {
            where,
            written: r.written,
            said: other[0]!,
            own: [...own].join(", "),
          })
        );
    }
    const values = valuesOf(figures, row);
    for (const x of wordFigures(words)) {
      const backed = values.some(
        (v) =>
          (v.unit === x.unit || (x.unit === "%" && v.unit === "pp")) &&
          Math.abs(v.value - x.value) <= Math.max(0.5, Math.abs(x.value) * 0.1)
      );
      if (!backed) flag(fill(w.sheet_word, { where, said: x.said }));
    }
    return out;
  };
}
