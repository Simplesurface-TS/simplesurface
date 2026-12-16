/**
 * Repairs before a slide is left out (release batch: no lost slides, ask for 8 and get 7 to 9). A slide is dropped only
 * when its repair fails. Each repair answers one cause (causes.ts):
 *
 *   typed_figure   a figure written into the slide's words is replaced, in code, by the fact of the row's own
 *                  material that holds that same figure ("$1.1–1.3 billion" with the two sources' figures
 *                  becomes both refs, so the slide cites both sources); a headline still typing a figure no fact
 *                  states gets ONE targeted rewrite that takes that figure out and keeps every other word (a small
 *                  call, not a whole fix round; code holds it to that, rewriteKeeps).
 *   chart_sum      a donut whose parts do not make the whole is drawn as bars (the parts are the facts' own values;
 *                  nothing is recomputed or invented).
 *   no_fact        a slide that stands on no fact is filled again from every figure-bearing passage of the sources it
 *                  was planned from (the report's part), not only the few it named.
 *
 * Code repairs are free; the two model calls are one small call each, counted in the job's spend like any other.
 */
import { strayFigures } from "@simplesurface/shared/design";
import { measureOf, readFigures, unitOf, VALUE_KINDS } from "@simplesurface/shared/figures";
import type { Msg } from "../moe-next/llm.js";
import { checkDesign } from "./checks.js";
import { periodAfter, samePeriod } from "./claims.js";
import { figureSpans, inHeading, type FactFigure, type FactItem, type Facts } from "./facts.js";
import type { PlannedSlide } from "./prompts.js";
import { failingFigures } from "./salvage.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Keys whose strings are data, not words a reader sees. */
const NOT_WORDS = new Set([
  "from",
  "facts",
  "value",
  "x",
  "y",
  "size",
  "delta",
  "ref",
  "of",
  "type",
  "icon",
  "skeleton",
  "calc",
  "quote",
  "unit",
  "period",
]);

const sameValue = (a: number, b: number) => a === b || Math.abs(a - b) <= Math.abs(b) * 1e-6;

/** What a figure counts, as one key: its currency, per cent, pp or × (the scale is not a different measure). */
const measureKey = (unit: string | null, scale: number) => {
  const m = measureOf({ unit, scale });
  return `${m.currency ?? ""}|${m.percent ? "%" : ""}|${m.unit ?? ""}`;
};

/** A figure as it reads: each number written (a range's two ends), its value with its scale, and what it counts. */
type Reading = { value: number; measure: string; tolerance?: number }[];
function readingOf(written: string): Reading {
  // "₹9,000 crore" and "₹90 billion" are one value.
  return readFigures(written, { every: true }).map((r) => ({
    value: r.value,
    measure: measureKey(r.unit, r.scale),
    tolerance: r.tolerance,
  }));
}

/**
 * A fact's figure as it reads: its record's value and unit (a table cell takes its column's: "14.16" under "USD billion"
 * is US$14.16 billion), a range its two ends as written. A table's heading gives its cells no unit (as the number check
 * reads them): Moe states the unit in each value column's header.
 */
function factReading(f: FactFigure): Reading {
  const r = readingOf(f.written);
  if (r.length !== 1) return r;
  return [{ value: f.value, measure: measureKey(f.unit, f.scale) }];
}
const sameReading = (a: Reading, b: Reading) =>
  a.length === b.length &&
  a.every((x, i) => sameValue(x.value, b[i]!.value) && x.measure === b[i]!.measure);
/**
 * A typed title figure that is a fact rounded as it is written (pass 2, item 7): "$12.8bn" for "$12.78 billion", within the
 * rounding its own digits show (the number reader's tolerance, the claim check's own rule), counting the same thing.
 */
const roundsTo = (typed: Reading, fact: Reading) =>
  typed.length === fact.length &&
  typed.every(
    (x, i) =>
      x.measure === fact[i]!.measure &&
      Math.abs(x.value - fact[i]!.value) <= (x.tolerance ?? 0) + Math.abs(x.value) * 1e-9
  );

/**
 * The units a figure is written with, by name (review of #1141): a word after a figure counts as its unit only when the
 * shared unit table (rule:units, F2/G2) has it as a unit that names what is counted, never a currency, per cent or
 * scale, so "4,000 US jobs" has none and "126 GW" is never "126.3 TWh". Case as written, then without case when only
 * one unit has the spelling.
 */
const isUnitWord = (w: string): boolean => {
  const u = unitOf(w);
  return !!u && !VALUE_KINDS.includes(u.kind);
};

/**
 * The unit written right after a figure (`after`: the text that follows it): "GW", "/kWh", "per kWh"; empty when the
 * next word is not a unit (isUnitWord).
 */
function unitWordAt(after: string): string {
  const m = /^(\s?\/\s?|\s(?:per)\s+|\s)(\p{L}[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u.exec(after);
  if (!m || !isUnitWord(m[2]!)) return "";
  const sep = m[1]!.trim();
  return sep === "/" ? `/${m[2]}` : sep ? `${sep} ${m[2]}` : m[2]!;
}

/** The unit its source writes right after a fact's mark ("126.3 [P1:n1] TWh" → "TWh"); empty when none. */
export function factUnitWord(facts: Facts, f: FactFigure): string {
  const text = facts.items.find((i) => i.id === f.itemId)?.text ?? "";
  const at = text.indexOf(`[${f.key}]`);
  return at < 0 ? "" : unitWordAt(text.slice(at + f.key.length + 2));
}

/** Words too common to tie a title to a sentence. */
const COMMON = new Set(
  (
    "about above after again against also among around because been before being below between both could does " +
    "down during each even from further have here into just more most much nearly near only other over same should " +
    "since some such than that their them then there these they this those through under until very were what when " +
    "where which while will with within would year years total grow grows grew growth rise rises rose fall falls fell " +
    "reach reaches reached reaching expected projected forecast estimated"
  ).split(" ")
);
/** A text's content words, singular and lower case: what a title and a fact's sentence must share. */
const contentWords = (t: string) =>
  new Set(
    (t.toLowerCase().match(/\p{L}[\p{L}'-]{3,}/gu) ?? [])
      .map((w) => w.replace(/'s$/, "").replace(/s$/, ""))
      .filter((w) => w.length >= 4 && !COMMON.has(w))
  );

/** Where a typed title figure stands: the words after it and the whole title. */
type Near = { after: string; text: string };

/**
 * A fact a typed title figure may stand for rounded (review of #1141, H1 and M1: "Margins fall to 12%" bound to an
 * "11.6% CAGR" of revenue, "126 GW" to 126.3 TWh, "40% of 2015 levels" to a 39.7% share in 2024, "$24.9bn for 2025–26"
 * to 2026's $24.85bn): the unit after each is the same, the period written after the typed figure is the fact's, and
 * the fact's sentence shares a content word with the title.
 */
function roundedFits(f: FactFigure, near: Near, facts: Facts): boolean {
  if (unitWordAt(near.after) !== factUnitWord(facts, f)) return false;
  const p = periodAfter(near.after);
  if (p) {
    const fp = f.period ?? (f.leadYears.length === 1 ? f.leadYears[0]! : null);
    if (!fp || !samePeriod(p, fp)) return false;
  }
  const said = contentWords(f.context);
  return [...contentWords(near.text)].some((w) => said.has(w));
}

/**
 * How a typed figure that several facts state binds. `"none"`: it binds to none (a slide's words: the same figure about
 * two things, c-dd06/5's 120.1, is not code's to choose between, and a point's label must be its fact's). `"first"`: a
 * title's figure that several facts of its row state is stated (thread a246d2e8, 14 Nov: "600,000" restated in three
 * sentences of one part read as "no fact states it"), so it binds to one of them: the first in the slide's `from`, else
 * the first stated.
 */
type Several = "none" | "first";

/**
 * The fact figure(s) that state a typed figure, by ref: only facts of the row's own material (`own`, item ids), and
 * only one whose value and what it counts (its currency, per cent, pp or ×) both agree with it
 * (c-dd01/3, c-dd06/5, round 2). A typed range is one fact that states that range, else each end its own fact that
 * states exactly that end: an end never binds to a range ("85" is not "85–90%"). Two facts that hold the same figure
 * about different things (c-dd06/5: 120.1 is "Netherlands · 2010" and "Australia · 2024") are not code's to choose
 * between: the one in the slide's `from` when only one is, else none (the rewrite asks the model, and code holds its
 * pick to the value: rewriteKeeps), unless `several` is "first". A heading of Moe's words states nothing (inHeading).
 */
function refsFor(
  typed: string,
  facts: Facts,
  own: ReadonlySet<string> | null,
  from: ReadonlySet<string>,
  read: (f: FactFigure) => Reading,
  several: Several,
  near?: Near
): string[] | null {
  const want = readingOf(typed);
  if (!want.length) return null;
  const pool = [...facts.figures.values()].filter((f) => (own ? own.has(f.itemId) : !inHeading(f)));
  const pick = (r: Reading) => {
    // The figure as written, else (none states it so) the one it rounds: "$12.8bn" is the "$12.78 billion" stated.
    const exact = pool.filter((f) => sameReading(read(f), r));
    // Only a row's title (on the card and at the build): a slide's own words keep the exact match, as a rounded figure
    // there met the period check as a new failure (replay of job 307ef068, "$24.85bn for 2025–26").
    // A rounded figure binds only to a fact that counts the same thing in the same period (roundedFits).
    const rounded =
      exact.length || several !== "first" || !near
        ? []
        : pool.filter((f) => roundsTo(r, read(f)) && roundedFits(f, near, facts));
    // Two facts that both round to it ("$13bn": 12.78 and 13.2), or one told twice, are not code's to choose between.
    const found = exact.length ? exact : rounded.length === 1 ? rounded : [];
    const named = found.filter((f) => from.has(f.itemId));
    // A sentence and a table cell giving one figure are one thing told twice; two cells of different rows or columns
    // are two things, and so are two different sentences (sprint A1: "the Netherlands rose only from 120.1 to 130.5
    // … Australia moved from 94.2 to 120.1" are two changes, so 120.1 is the Netherlands' 2010 and Australia's 2024).
    const one = (list: FactFigure[]) => {
      const cells = new Set(list.filter((f) => f.context.includes(" · ")).map((f) => f.context));
      const sentences = new Set(
        list
          .filter((f) => !f.context.includes(" · "))
          .map((f) => f.context.replace(/\s+/g, " ").trim())
      );
      return list.length > 0 && cells.size <= 1 && sentences.size <= 1 ? list[0]! : null;
    };
    return (
      one(named) ?? one(found) ?? (several === "first" ? (named[0] ?? found[0] ?? null) : null)
    );
  };
  const whole = pick(want);
  if (whole) return [whole.key];
  if (want.length < 2) return null;
  const refs: string[] = [];
  for (const end of want) {
    const f = pick([end]);
    if (!f) return null;
    refs.push(f.key);
  }
  return refs;
}

/**
 * A slide's own material when the caller names none: the items of the sources its `from` names (a row's slide draws
 * only on its row's sources, make.ts rowSlide); a slide that names nothing (an analyst's own slide's words, read
 * against a change's own facts) takes the facts it was given.
 */
function materialOf(facts: Facts, from: ReadonlySet<string>): ReadonlySet<string> | null {
  if (!from.size) return null;
  const sources = new Set(facts.items.filter((i) => from.has(i.id)).map((i) => i.sourceId));
  return new Set(facts.items.filter((i) => sources.has(i.sourceId)).map((i) => i.id));
}

/** The words of a slide where a typed figure may stand (a headline, a so-what, a takeaway, a note, a point). */
export function eachWord(
  v: unknown,
  fn: (text: string, set: (t: string) => void) => void,
  key = ""
) {
  if (Array.isArray(v)) {
    v.forEach((x, i) => {
      if (typeof x === "string" && !NOT_WORDS.has(key))
        fn(x, (t) => {
          v[i] = t;
        });
      else eachWord(x, fn, key);
    });
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (NOT_WORDS.has(k)) continue;
      if (typeof x === "string") fn(x, (t) => (v[k] = t));
      else eachWord(x, fn, k);
    }
  }
}

export type Repair = { slide: unknown; did: string };

/**
 * A figure typed in the slide's words, replaced by the fact that states it. Only when every typed figure in a text has a
 * fact: a text with one that no fact states is left as it is (the rewrite below, or the slide's fix round, handles it).
 * A range typed over two sources ("$1.1–1.3 billion": one source says 1.1, another 1.3) becomes both figures, each its
 * own ref, so the slide's source line names both sources. `own`: the item ids of the row's own material; absent, the
 * sources the slide's `from` names (materialOf). Never another row's fact. `several`: how a figure several facts state
 * binds (Several): "first" only for a row's title, on the card and at the build alike.
 */
export function substituteTypedFigures(
  raw: unknown,
  facts: Facts,
  own?: ReadonlySet<string>,
  several: Several = "none"
): Repair | null {
  if (!isObj(raw)) return null;
  const s = clone(raw);
  const from = new Set(Array.isArray(s.from) ? (s.from as string[]) : []);
  const scope = own ?? materialOf(facts, from);
  const readings = new Map<string, Reading>();
  const read = (f: FactFigure) => {
    let r = readings.get(f.key);
    if (!r) readings.set(f.key, (r = factReading(f)));
    return r;
  };
  const done: string[] = [];
  eachWord(s, (text, set) => {
    // Refs already in braces are not typed figures.
    const bare = text.replace(/\{[^{}]*\}/g, (m) => " ".repeat(m.length));
    // Where the check found a typed figure (it splits a range in two), and the figures as the facts read them (a range
    // stays one, with its unit and scale): a span the check flagged is the one replaced.
    const flagged: [number, number][] = [];
    let from0 = 0;
    for (const stray of strayFigures(bare)) {
      const at = bare.indexOf(stray, from0);
      if (at < 0) continue;
      flagged.push([at, at + stray.length]);
      from0 = at + stray.length;
    }
    let out = text;
    for (const span of figureSpans(bare)
      .filter((sp) => flagged.some(([a, z]) => sp.start < z && a < sp.end))
      .reverse()) {
      const near = { after: bare.slice(span.end), text: bare };
      const refs = refsFor(span.written, facts, scope, from, read, several, near);
      if (!refs) continue;
      const put = [...new Set(refs)].map((r) => `{${r}}`).join(" to ");
      out = `${out.slice(0, span.start)}${put}${out.slice(span.end)}`;
      done.push(span.written);
    }
    if (out !== text) set(out);
  });
  return done.length
    ? { slide: s, did: `a typed figure (${done.join(", ")}) replaced by the source's own` }
    : null;
}

/** Two plain points: a body no check can fail, so the only overflow a slide made of it can show is its headline's. */
const MEASURE_BODY = [
  {
    type: "points",
    title: "Points",
    items: [
      { icon: "target", heading: "One", text: "One point." },
      { icon: "target", heading: "Two", text: "Two points." },
    ],
  },
];

/**
 * A headline fits its slide as written: the layout itself lays it out where it will sit, in the deck's own theme font,
 * on the runs it draws (refs as their figures, a figure never broken across lines), and finds no overflow on it: at
 * most two lines, no word wider than the box (V6). The one measure for the card's note, the build's headline and the
 * slide's own check (sprint B, item 3; review of #1076: an Arial measure passed titles the theme font ran to three).
 */
export function headlineFits(text: string, facts: Facts): boolean {
  const design = checkDesign(
    { skeleton: "full", headline: text, blocks: MEASURE_BODY, from: [] },
    facts,
    { section: "", page: null, summary: false }
  );
  if ("frameError" in design || !design.check) return true;
  return !design.check.failures.some((f) => f.check === "V6" && /^Headline\b/.test(f.reason));
}

/**
 * What keeps a signed-off title from being built as written (tester trace 10 Nov, claim 2): it does not fit a slide
 * even wrapped, or it states figures its row's own material (`own`, item ids) does not give. Read the same way on the
 * outline card, before Make, and at the build (make.ts settleHeadline binds the same way: a figure several facts of the
 * row state is stated). `unread`: those of `figures` the facts' reader never reads as a figure (failingFigures).
 */
export function titleProblems(
  title: string,
  facts: Facts,
  own: ReadonlySet<string>
): { long: boolean; figures: string[]; unread: string[] } {
  const bound = substituteTypedFigures({ headline: title }, facts, own, "first");
  const headline = bound ? (bound.slide as { headline: string }).headline : title;
  const failing = failingFigures(headline, facts, false);
  return {
    long: !headlineFits(title, facts),
    figures: [...new Set(failing.map((f) => f.written))],
    unread: [...new Set(failing.filter((f) => f.unread).map((f) => f.written))],
  };
}

/** A donut that cannot be a donut (its parts do not make the whole) drawn as ranked bars with the same parts. */
export function donutToBars(raw: unknown): Repair | null {
  if (!isObj(raw) || !Array.isArray(raw.blocks)) return null;
  const s = clone(raw);
  let did = false;
  for (const b of s.blocks as unknown[]) {
    if (!isObj(b) || b.type !== "donut" || !Array.isArray(b.parts)) continue;
    b.type = "bar_ranked";
    b.items = b.parts;
    delete b.parts;
    did = true;
  }
  return did ? { slide: s, did: "a chart whose parts did not make the whole drawn as bars" } : null;
}

/* ── The model's two small repairs ─────────────────────────────────── */

/** Which words of the slide a failure about a typed figure names: its headline or its so-what. */
export function typedWords(failures: readonly string[]): ("headline" | "sowhat")[] {
  const out = new Set<"headline" | "sowhat">();
  for (const f of failures) {
    if (/^Headline types a figure/.test(f)) out.add("headline");
    if (/^So-what types a figure/.test(f)) out.add("sowhat");
    if (/^The headline or so-what states/.test(f)) out.add("headline");
  }
  return [...out];
}

/**
 * One targeted rewrite of a headline (or so-what) that names a figure its sources do not give: that figure out, every
 * other word kept. The analyst signed the title off (tester trace 10 Nov, claim 2), and a fact put in its place says
 * something else (c-dd10/3, c-dd07/3, c-dd05/5), so no facts are offered; code holds the reply to it (rewriteKeeps).
 */
export function rewriteMessages(
  slide: Obj,
  which: "headline" | "sowhat",
  failures: readonly string[],
  facts: Facts,
  own?: ReadonlySet<string>
): Msg[] {
  const text = String(slide[which] ?? "");
  const from = new Set(Array.isArray(slide.from) ? (slide.from as string[]) : []);
  const same = sameFigureFacts(text, facts, own ?? materialOf(facts, from));
  return [
    {
      role: "system",
      content:
        "You take a figure out of one line of a slide, because code found no one fact of its sources that gives it. Keep every word that is not the failing figure, in the same order. Code checks it: no other word may go, and a ref in braces may stand only for that very figure.",
    },
    {
      role: "user",
      content: [
        `THE SLIDE'S ${which === "headline" ? "HEADLINE" : "SO-WHAT"}: ${text}`,
        `Code rejected it:\n${failures.map((f) => `- ${f}`).join("\n")}`,
        ...(same.length
          ? [
              `FACTS THAT GIVE THE SAME FIGURE (ref = figure as written: what it is):\n${same.join("\n")}`,
            ]
          : []),
        `Write the ${which === "headline" ? "headline" : "so-what"} again. Keep every word that is not the failing figure. ${same.length ? "Where one of the facts above is that same figure about the same thing, put its ref in braces in its place. Otherwise take" : "Take"} the figure out, with only the fewest words that cannot stand without it (its unit, or a word such as "of" that would hang), and add at most two small words where the sentence needs them to read. Never put a different figure in its place. Return JSON only: {"${which}":"…"}`,
      ].join("\n\n"),
    },
  ];
}

/** Each figure of a reading on its own, and the whole: what a fact put in for it may hold. */
const partsOf = (r: Reading): Reading[] => (r.length > 1 ? [r, ...r.map((x) => [x])] : [r]);

/** The facts of a slide's own material that hold exactly a failing figure of a line: "{ref} = written: context". */
function sameFigureFacts(
  text: string,
  facts: Facts,
  own: ReadonlySet<string> | null,
  limit = 12
): string[] {
  const wanted = failingFigures(text, facts, false).flatMap((f) => partsOf(readingOf(f.written)));
  if (!wanted.length) return [];
  const out: string[] = [];
  for (const f of facts.figures.values()) {
    if (own ? !own.has(f.itemId) : inHeading(f)) continue;
    const r = factReading(f);
    if (!wanted.some((w) => sameReading(r, w))) continue;
    out.push(`{${f.key}} = ${f.written}: ${f.context.replace(/\s+/g, " ").slice(0, 160)}`);
    if (out.length >= limit) break;
  }
  return out;
}

const REF_IN = /\{([^{}]+)\}/g;
/** A word as compared: lower case, without the punctuation around it. */
const bareWord = (w: string) =>
  w.toLowerCase().replace(/^[^\p{L}\p{N}{$€£₹%]+|[^\p{L}\p{N}}%]+$/gu, "");

/**
 * Code's hold on a rewrite of a line that names a figure its sources do not give: a ref it adds holds exactly that
 * figure (a fact of another value put in its place says something else: c-dd10/3's "44 years" became 1,569, c-dd07/3's
 * "48×" became US$285.9 billion, c-dd05/5's 40.4% became 93.9%), it types no figure, and it keeps, in order, every word that is not a
 * failing figure, save the two words either side of one (its unit, a word that would hang); at most two words added
 * for each figure taken out. Tester trace 10 Nov: "Six months to May 2027" went with "8.6%"; "in the six months" with
 * "10.1%".
 */
export function rewriteKeeps(before: string, after: string, facts: Facts): boolean {
  const failing = failingFigures(before, facts, false);
  if (!failing.length) return before.trim() === after.trim();
  if (failingFigures(after, facts, false).length) return false;
  const inFailing = (at: number, end: number) => failing.some((f) => f.start < end && at < f.end);
  // Every ref the line had (outside a failing figure) stays, once each, in its order: none moved into the failing
  // figure's place, none dropped, none doubled (review of #1072: Mexico's {A1:n23} copied in for China's 40.4%).
  const kept = [...before.matchAll(REF_IN)]
    .filter((m) => !inFailing(m.index!, m.index! + m[0].length))
    .map((m) => m[1]!.trim());
  const had = new Map<string, number>();
  for (const r of kept) had.set(r, (had.get(r) ?? 0) + 1);
  const wanted = failing.flatMap((f) => partsOf(readingOf(f.written)));
  const seen = new Map<string, number>();
  const old: string[] = [];
  const fresh = new Set<number>();
  for (const m of after.matchAll(REF_IN)) {
    const ref = m[1]!.trim();
    const n = (seen.get(ref) ?? 0) + 1;
    seen.set(ref, n);
    if (n <= (had.get(ref) ?? 0)) {
      old.push(ref);
      continue;
    }
    // A ref beyond the line's own stands only for a failing figure, holding exactly it (its value and what it counts).
    const f = facts.figures.get(ref);
    if (!f || !wanted.some((w) => sameReading(factReading(f), w))) return false;
    fresh.add(m.index!);
  }
  if (old.join(" ") !== kept.join(" ")) return false;
  const words = [...before.matchAll(/\S+/g)].map((m) => ({
    word: bareWord(m[0]),
    figure: inFailing(m.index!, m.index! + m[0].length),
    ref: /\{[^{}]+\}/.test(m[0]),
  }));
  const near = (i: number) => words.some((w, k) => w.figure && Math.abs(k - i) <= 2 && k !== i);
  // A ref put in for the figure stands where the figure stood: it is not a word added.
  const out = [...after.matchAll(/\S+/g)]
    .filter((m) => ![...fresh].some((at) => at >= m.index! && at < m.index! + m[0].length))
    .map((m) => bareWord(m[0]))
    .filter(Boolean);
  let at = 0;
  let added = 0;
  for (const [i, w] of words.entries()) {
    if (w.figure || !w.word) continue;
    if (out[at] === w.word) {
      at++;
      continue;
    }
    const next = out.indexOf(w.word, at);
    // A word beside the figure may go, or stand a word or two on (after a word added for the sentence to read); a ref
    // never goes.
    if (near(i) && !w.ref) {
      if (next >= 0 && next - at <= 2) {
        added += next - at;
        at = next + 1;
      }
      continue;
    }
    if (next < 0) return false;
    added += next - at;
    at = next + 1;
  }
  added += out.length - at;
  return added <= 2 * failing.length;
}

/** The rewritten line from the model's reply, or null when it gave none. */
export function rewrittenLine(data: unknown, which: "headline" | "sowhat"): string | null {
  const v = isObj(data) ? data[which] : null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Figure-bearing passages of the sources a slide was planned from, widest first, within a size: the refill's facts. */
export function widerItems(
  facts: Facts,
  planned: PlannedSlide,
  maxItems = 14,
  maxChars = 14_000
): FactItem[] {
  const named = new Set(planned.from);
  const sources = new Set(facts.items.filter((i) => named.has(i.id)).map((i) => i.sourceId));
  const pool = facts.items.filter((i) => (sources.size ? sources.has(i.sourceId) : true));
  // The passages it named first (in order), then the rest of its sources with figures.
  const ordered = [
    ...pool.filter((i) => named.has(i.id)),
    ...pool.filter((i) => !named.has(i.id) && i.refs.length > 0),
  ];
  const out: FactItem[] = [];
  let used = 0;
  for (const it of ordered) {
    if (out.length >= maxItems || used + it.text.length > maxChars) continue;
    out.push(it);
    used += it.text.length;
  }
  return out;
}
