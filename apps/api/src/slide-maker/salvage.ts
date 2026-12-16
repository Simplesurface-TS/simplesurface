/**
 * No slide is ever dropped for a figure or a chart (CEO, 19 Oct): the outline has N rows and the deck N slides. When a
 * repair (repair.ts) cannot make a slide pass, the smallest whole removal does (decks S3: never a bare figure):
 *
 *   removeFigureWords   a figure that fails the check goes with its whole sentence: the takeaway, point, finding,
 *                       note or so-what it is in. A headline's figure (after the one rewrite call) goes with its
 *                       clause, by the filing's clause cutter (filing/leave-out.ts); a headline the cutter can't keep
 *                       readable is left for the text slide below.
 *   chartToText         a chart that cannot be drawn from sourced values becomes its sourced figures as plain points; with
 *                       fewer than two, the chart is left out and the slide keeps its words.
 *   removeLabelled      one labelled figure that disagrees with another slide's goes.
 *   fallbackSlide       a slide with nothing sourced left: its headline over whole sentences of its row's own material
 *                       (Moe's answers and simpledoc parts), with no labels and no links. An answer's material is
 *                       only its cited content (document-agents/deck-material.ts citedOnly), so a sentence taken
 *                       here is a cited one: never Moe's narration around its findings (walk 5 Nov b).
 *
 * Each returns what it removed so the card can say so in the analyst's words (causes.ts removedNote).
 */
import { cleanWords, strayFigures } from "@simplesurface/shared/design";
import { cut, sentenceRemoval, type Span } from "../moe-next/filing/leave-out.js";
import { labelled } from "./checks.js";
import { figureSpans, partTitle, type FactItem, type Facts } from "./facts.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Keys whose strings are data, not words a reader sees (as repair.ts eachWord). */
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

const wordsIn = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** What a headline cannot end on once a clause is cut: what is left would hang. */
const DANGLING =
  /(?:\b(?:and|or|but|to|of|at|with|by|from|in|for|that|which|as|than|the|a|an|per|about|over|under)|[$€£₹%/])\s*$/i;

/**
 * The failing figures of a text as spans, with what each is as written: refs the sources do not hold, worked-out figures
 * (when `calcs`, or when one of their refs is not held) and typed figures. `unread`: a typed mark the facts' reader does
 * not read as a figure ("4-hour", "under 1 GW": a small whole count), so no fact can ever state it.
 */
export function failingFigures(
  text: string,
  facts: Facts,
  calcs: boolean
): (Span & { written: string; unread?: true })[] {
  const out: (Span & { written: string; unread?: true })[] = [];
  for (const m of text.matchAll(/\{([^{}]+)\}/g)) {
    const body = m[1]!.trim();
    const parts = body.split(/\s+/);
    const bad =
      parts.length === 1
        ? !facts.figures.has(parts[0]!)
        : calcs || parts.slice(1).some((r) => !facts.figures.has(r));
    if (bad)
      out.push({
        start: m.index!,
        end: m.index! + m[0].length,
        written: facts.figures.get(body)?.written ?? "a worked-out figure",
      });
  }
  const bare = text.replace(/\{[^{}]*\}/g, (x) => " ".repeat(x.length));
  const marks: [number, number][] = [];
  let from = 0;
  for (const f of strayFigures(bare)) {
    const at = bare.indexOf(f, from);
    if (at < 0) continue;
    marks.push([at, at + f.length]);
    from = at + f.length;
  }
  // Each mark the check makes is a typed figure: the figure as the facts read it when they read one there (a range stays
  // one), else the mark itself ("slide 2"'s "2" is typed to the check even where no reader sees a quantity).
  const spans = figureSpans(bare);
  for (const [a, z] of marks) {
    if (out.some((o) => o.start < z && a < o.end)) continue;
    const sp = spans.find((x) => x.start < z && a < x.end);
    out.push(
      sp
        ? { start: sp.start, end: sp.end, written: sp.written }
        : { start: a, end: z, written: bare.slice(a, z), unread: true }
    );
  }
  return out.sort((a, z) => a.start - z.start);
}

/**
 * A headline without its failing figures: the clauses that hold them cut out (the filing's clause cutter), or null when
 * that would leave no readable claim (the figure sits in its subject, or what is left hangs). Unchanged when nothing
 * fails.
 */
export function headlineWithout(headline: string, facts: Facts): string | null {
  const spans = failingFigures(headline, facts, true);
  if (!spans.length) return headline;
  const r = sentenceRemoval(headline, spans);
  if (r.level !== "clause") return null;
  const left = cut(headline, r.ranges)
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/[\s,;:–—-]+$/, "")
    .trim();
  if (wordsIn(left) < 3 || DANGLING.test(left) || failingFigures(left, facts, true).length)
    return null;
  return left;
}

/** The failing figures anywhere in a value's words, as written. */
function failing(v: unknown, facts: Facts, calcs: boolean, key = ""): string[] {
  if (typeof v === "string")
    return NOT_WORDS.has(key) ? [] : failingFigures(v, facts, calcs).map((x) => x.written);
  if (Array.isArray(v)) return v.flatMap((x) => failing(x, facts, calcs, key));
  if (isObj(v))
    return Object.entries(v).flatMap(([k, x]) =>
      NOT_WORDS.has(k) ? [] : failing(x, facts, calcs, k)
    );
  return [];
}

/** Every line of words a slide shows (its headline, takeaways, so-what, notes, points …), never its data. */
export function wordsShown(v: unknown, key = ""): string[] {
  if (typeof v === "string") return NOT_WORDS.has(key) || !v.trim() ? [] : [v];
  if (Array.isArray(v)) return v.flatMap((x) => wordsShown(x, key));
  if (isObj(v))
    return Object.entries(v).flatMap(([k, x]) => (NOT_WORDS.has(k) ? [] : wordsShown(x, k)));
  return [];
}

/**
 * Inside a block: an entry of a list whose words hold a failing figure goes whole (a point, a row, an event, a stage, a
 * side's line); a lone line that does (a title, a label) is emptied.
 */
function pruneBlock(b: Obj, facts: Facts, calcs: boolean, removed: string[]) {
  for (const [k, x] of Object.entries(b)) {
    if (NOT_WORDS.has(k)) continue;
    if (Array.isArray(x)) {
      b[k] = x.filter((el) => {
        const f = failing(el, facts, calcs, k);
        removed.push(...f);
        return !f.length;
      });
    } else if (typeof x === "string") {
      const f = failing(x, facts, calcs, k);
      if (f.length) {
        removed.push(...f);
        b[k] = "";
      }
    } else if (isObj(x)) pruneBlock(x, facts, calcs, removed);
  }
}

/**
 * The figures of a slide's words that fail go out, each with its whole sentence (decks S3): typed figures, refs the
 * sources do not hold and (when `calcs`) worked-out figures. A takeaway, finding or point holding one goes whole; a
 * so-what goes; a note is emptied; inside a block the list entry goes. A headline loses the failing figure's clause, or
 * is kept as it is when no clause can go (fallbackSlide then gives the slide a readable headline). Returns the figures
 * as written, for the record; null when nothing was removed.
 */
export function removeFigureWords(
  raw: unknown,
  facts: Facts,
  calcs: boolean
): { slide: unknown; removed: string[] } | null {
  if (!isObj(raw)) return null;
  const s = clone(raw);
  const removed: string[] = [];
  for (const [k, x] of Object.entries(s)) {
    if (NOT_WORDS.has(k) || k === "blocks") continue;
    if (k === "headline" && typeof x === "string") {
      const f = failingFigures(x, facts, calcs);
      const kept = f.length ? headlineWithout(x, facts) : null;
      if (kept !== null && kept !== x) {
        s.headline = kept;
        removed.push(...f.map((y) => y.written));
      }
      continue;
    }
    if (typeof x === "string") {
      const f = failing(x, facts, calcs, k);
      if (f.length) {
        removed.push(...f);
        delete s[k];
      }
      continue;
    }
    if (Array.isArray(x)) {
      // Notes sit one under each block, in order: a failing one is emptied so the others keep their places.
      if (k === "notes") {
        s[k] = x.map((n) => {
          const f = failing(n, facts, calcs, k);
          removed.push(...f);
          return f.length ? "" : n;
        });
        continue;
      }
      s[k] = x.filter((el) => {
        const f = failing(el, facts, calcs, k);
        removed.push(...f);
        return !f.length;
      });
    }
  }
  if (Array.isArray(s.blocks))
    for (const b of s.blocks as unknown[]) if (isObj(b)) pruneBlock(b, facts, calcs, removed);
  return removed.length ? { slide: s, removed } : null;
}

const CHARTS = new Set([
  "column",
  "bar_ranked",
  "line",
  "donut",
  "stacked",
  "waterfall",
  "scatter",
  "area",
  "combo",
  "table",
]);

/** A chart that cannot be drawn: its sourced figures as points, else the chart left out. */
export function chartToText(
  raw: unknown,
  facts: Facts
): { slide: unknown; how: "text" | "left_out" } | null {
  if (!isObj(raw) || !Array.isArray(raw.blocks)) return null;
  const s = clone(raw);
  let how: "text" | "left_out" | null = null;
  const blocks: unknown[] = [];
  for (const b of s.blocks as unknown[]) {
    if (!isObj(b) || !CHARTS.has(String(b.type))) {
      blocks.push(b);
      continue;
    }
    const seen = new Set<string>();
    const pairs = labelled({ blocks: [b] }).filter((p) => {
      if (!facts.figures.has(p.ref) || seen.has(p.ref)) return false;
      seen.add(p.ref);
      return true;
    });
    if (pairs.length >= 2) {
      blocks.push({
        type: "points",
        ...(typeof b.title === "string" ? { title: b.title } : {}),
        items: pairs.slice(0, 6).map((p) => ({
          icon: "target",
          heading: p.label.trim().split(/\s+/).slice(0, 4).join(" "),
          text: `{${p.ref}}`,
        })),
      });
      how = how ?? "text";
    } else how = "left_out";
  }
  if (!how) return null;
  s.blocks = blocks;
  if (s.skeleton === "two" && blocks.length === 1) {
    s.skeleton = "full";
    delete s.notes;
  }
  return { slide: s, how };
}

/** One labelled figure out of a slide: the bar, tile, point or part with this label (two or more are left). */
export function removeLabelled(raw: unknown, label: string): unknown | null {
  if (!isObj(raw)) return null;
  const s = clone(raw);
  let did = false;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (Array.isArray(x) && x.length > 2) {
        const kept = x.filter((el) => !(isObj(el) && el.label === label && isObj(el.value)));
        if (kept.length !== x.length && kept.length >= 2) {
          v[k] = kept;
          did = true;
        }
      }
      walk(v[k]);
    }
  };
  walk(s.blocks);
  return did ? s : null;
}

/** One step of a salvage, for the record and the card (causes.ts Removed: its element and how). */
export type SalvageStep = {
  element: "figure" | "chart" | "slide";
  how: "left_out" | "text" | "sentences";
  /** The failing figures removed, as written (a figure step only). */
  figures: string[];
};

/** A slide as the caller's own check reads it: its words (a check may tidy them), what still fails, and whether it lays out. */
export type Rechecked = { raw: unknown; failures: readonly string[]; drawn: boolean };

/**
 * The one salvage both paths run (CEO, 19 Oct: never drop a slide), so a new deck's slide and a slide added to a deck keep
 * the same rule: what still fails after the fix rounds loses only the failing element, in order (each checked again by
 * the caller's own check before the next is tried):
 *
 *   the figure     its whole sentence (removeFigureWords);
 *   the chart      its sourced figures as points, else left out (chartToText);
 *   `between`      the caller's own step, when it has one (a new deck: a labelled figure another slide gives otherwise);
 *   the slide      still failing, or not drawable: its headline over whole sentences of its own material (fallbackSlide).
 *
 * `onStep` hears each step as it lands. Code only, no model call. What comes back is the slide as last checked.
 */
export function salvageSlide(
  start: Rechecked,
  facts: Facts,
  o: {
    planned: FallbackPlan;
    /** The slide's own material (a new deck: its outline row's; an added slide: what it names). */
    items: readonly FactItem[];
    /**
     * What the deck already shows (a new deck: every headline and what earlier fallback slides took), so a fallback
     * slide shows its evidence once. The salvage adds what its fallback shows. Absent: the slide stands alone.
     */
    shown?: DeckShown;
    check: (raw: unknown, step: SalvageStep["element"]) => Rechecked;
    between?: (now: Rechecked) => Rechecked;
    onStep?: (step: SalvageStep) => void;
  }
): Rechecked {
  let now = start;
  const step = (s: SalvageStep) => o.onStep?.(s);
  if (now.failures.length) {
    const f = removeFigureWords(now.raw, facts, true);
    if (f) {
      now = o.check(f.slide, "figure");
      step({ element: "figure", how: "left_out", figures: f.removed });
    }
  }
  if (now.failures.length) {
    const c = chartToText(now.raw, facts);
    if (c) {
      now = o.check(c.slide, "chart");
      step({ element: "chart", how: c.how, figures: [] });
    }
  }
  if (o.between) now = o.between(now);
  if (now.failures.length || !now.drawn) {
    // The fallback's forms, best first (fallbackSlides): the first that passes its checks. When none does (a headline
    // they share can fail them all), a table is never the one kept: the first drawn sentence form is, whose sentences
    // were taken only when no figure in them fails (PR 1075 review), else the last form. The check leaves the caller's
    // slide at what it checked last, so a form chosen earlier is checked again.
    const forms = fallbackSlides(o.planned, o.items, facts, o.shown);
    let pick: { form: Fallback; r: Rechecked } | null = null;
    let last: Fallback | null = null;
    for (const form of forms) {
      const r = o.check(form.slide, "slide");
      last = form;
      if (r.drawn && !r.failures.length) {
        pick = { form, r };
        break;
      }
      if (!form.table && (!pick || (r.drawn && !pick.r.drawn))) pick = { form, r };
    }
    pick ??= { form: last!, r: o.check(last!.slide, "slide") };
    now = pick!.form === last ? pick!.r : o.check(pick!.form.slide, "slide");
    if (o.shown) {
      for (const l of pick!.form.lines) o.shown.lines.add(lineKey(l));
      if (pick!.form.table) o.shown.tables.add(pick!.form.table);
    }
    step({ element: "slide", how: "sentences", figures: [] });
  }
  return now;
}

/**
 * Markdown a slide never shows: images, links (their words stay) and citation marks (the design library's cleanWords,
 * the drawing's own cleaner: "[[10]](https://…)" goes whole, never leaving "[]("), emphasis, code ticks, heading and
 * list marks.
 */
const plainMarkdown = (t: string): string =>
  cleanWords(t.replace(/!\[[^\]]*\]\([^)]*\)/g, ""))
    .replace(/[*_`]+/g, "")
    .replace(/^\s*(?:#{1,6}|[-+>]|\d+[.)])\s+/gm, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();

/** At most this many words in a fallback sentence: a point's text holds 30 (the design library's limit). */
const POINT_WORDS = 28;

/**
 * The whole sentences of a passage, each figure as its ref, with no marks, links or markdown; a sentence too long for a
 * point is left out, never cut short. A table gives none.
 */
export function sentencesOf(it: FactItem, facts: Facts, maxWords = POINT_WORDS): string[] {
  let text = it.text.replace(/^[A-Z]\d+\.[pt]\d+:\s*/, "");
  if (/^a table\./.test(text) || /^\s*\|/.test(text)) return [];
  for (const f of facts.figures.values())
    if (f.itemId === it.id) text = text.split(`${f.written} [${f.key}]`).join(`{${f.key}}`);
  text = plainMarkdown(text.replace(/\s*\[[A-Z]\d+:n\d+\]/g, ""));
  return (text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [])
    .map((x) => x.trim())
    .filter((x) => wordsIn(x) >= 4 && wordsIn(x) <= maxWords && /[.!?]$/.test(x));
}

/** The words of a line that say what it is about (no refs, no short words). */
const aboutWords = (t: string) =>
  new Set(
    t
      .replace(/\{[^{}]*\}/g, " ")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3)
  );

/** The rows of a table passage as lines a point can hold: "Private label: {A1:n2}, 2025" (figures as their refs). */
function tableLines(it: FactItem): string[] {
  if (!/^[A-Z]\d+\.t\d+$/.test(it.id)) return [];
  const rows = it.text
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim().replace(/\s*\[([A-Z]\d+:n\d+)\]/g, (_m, k: string) => ` {${k}}`))
    );
  return rows
    .slice(1)
    .map((cells) => {
      // A cell that holds a figure keeps only its ref: the figure as the source wrote it is the ref's own.
      const shown = cells.map((c) =>
        /\{[A-Z]\d+:n\d+\}/.test(c) ? c.replace(/^.*?(\{[^{}]+\}).*$/, "$1") : c
      );
      const [head, ...rest] = shown.filter(Boolean);
      return head && rest.length ? `${head}: ${rest.join(", ")}` : "";
    })
    .filter((x) => x && wordsIn(x) <= POINT_WORDS);
}

/** A planned slide as the fallback reads it: its headline, the items it was planned from, and the row it is about. */
export type FallbackPlan = { headline: string; from: string[]; focus?: string };

/**
 * What a deck already shows, so a fallback slide shows its row's evidence once (round 2, c-dd07: the same three
 * sentences on all five fallback slides). `lines` are headlines and sentences already on a slide (as lineKey reads
 * them); `tables` the tables a fallback slide already drew; `others` the items other slides were planned from, which
 * this slide leaves to them unless it has nothing else.
 */
export type DeckShown = { lines: Set<string>; tables: Set<string>; others: ReadonlySet<string> };

/** A line as two slides are compared: case, spacing and closing stops aside. */
export const lineKey = (t: string): string =>
  t
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** One form a fallback slide can take: the slide, the lines it shows, and the table it draws. */
export type Fallback = { slide: Record<string, unknown>; lines: string[]; table?: string };

/** Citation marks a table cell carries ("[1, 2]"): marks, not words a slide shows. */
const CITE_MARKS = /\s*\[\d+(?:\s*,\s*\d+)*\]/g;
const ONE_REF = /^\{[A-Z]\d+:n\d+\}$/;

/**
 * A table of the facts as the ordinary table block: its own header and rows, each figure as its ref (a cell with words
 * beside its figure keeps them: "nearly {A1:n2}"), a column holding only citation marks left out, and a fact for every
 * figure (its row as the label, the period its record gives). Null when the table does not fit a table block (2 to 8
 * rows, 6 columns, 6 words a cell) or its rows have no labels: the fallback then shows sentences.
 */
function tableOf(it: FactItem, facts: Facts, focus: string | undefined) {
  if (!/^[A-Z]\d+\.t\d+$/.test(it.id)) return null;
  // The whole figure as written, then its mark, becomes the ref ("$1.2 bn [A1:n2]" → "{A1:n2}"); a mark not right
  // after its figure as written is a cell code cannot read, so the table is not drawn.
  const cellOf = (raw: string): string | null => {
    let out = raw.replace(CITE_MARKS, "");
    for (let m = /\s*\[([A-Z]\d+:n\d+)\]/.exec(out); m; m = /\s*\[([A-Z]\d+:n\d+)\]/.exec(out)) {
      const written = facts.figures.get(m[1]!)?.written;
      const before = out.slice(0, m.index).trimEnd();
      if (!written || !before.endsWith(written)) return null;
      out = `${before.slice(0, before.length - written.length)}{${m[1]}}${out.slice(m.index + m[0].length)}`;
    }
    return out.trim();
  };
  const grid = it.text
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map(cellOf)
    );
  if (grid.some((r) => r.some((c) => c === null))) return null;
  const body = (grid as string[][]).slice(1);
  if (body.length < 2 || body.length > 8) return null;
  // The header's figures are words of its labels ("S&P 500"): written as the source wrote them, never refs.
  const head = it.text
    .split("\n")
    .find((l) => l.trim().startsWith("|"))!
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) =>
      c
        .replace(CITE_MARKS, "")
        .replace(/\s*\[[A-Z]\d+:n\d+\]/g, "")
        .trim()
    );
  const keep = head
    .map((_, c) => c)
    .filter((c) => c === 0 || body.some((r) => (r[c] ?? "").length > 0));
  if (keep.length < 2 || keep.length > 6) return null;
  if (body.some((r) => !r[0] || /\{/.test(r[0]))) return null;
  const refs: string[] = [];
  const rows = body.map((r) => ({
    label: plainMarkdown(r[0]!),
    cells: keep.slice(1).map((c): { ref: string } | { text: string } => {
      const v = r[c] ?? "";
      if (ONE_REF.test(v)) {
        refs.push(v.slice(1, -1));
        return { ref: v.slice(1, -1) };
      }
      for (const m of v.matchAll(/\{([A-Z]\d+:n\d+)\}/g)) refs.push(m[1]!);
      return { text: v ? plainMarkdown(v) : "—" };
    }),
  }));
  if (rows.some((r) => r.cells.some((c) => "text" in c && wordsIn(c.text) > 6))) return null;
  if (!refs.length || refs.some((r) => !facts.figures.has(r))) return null;
  const block = {
    type: "table",
    title: partTitle(it.heading ?? "").trim() || plainMarkdown(head[0] ?? ""),
    columns: keep.map((c) => plainMarkdown(head[c] ?? "")),
    rows,
    ...(focus && rows.some((r) => r.label === focus) ? { focus_row: focus } : {}),
  };
  // No string of the table may hold a figure the checks fail, as no sentence the fallback takes may: a typed figure in
  // a header ("S&P 500") would be turned into a ref the header then prints (c-dd10 slide 11, PR 1075 review).
  const words = [
    block.title,
    ...block.columns,
    ...rows.map((r) => r.label),
    ...rows.flatMap((r) => r.cells.flatMap((c) => ("text" in c ? [c.text] : []))),
  ];
  if (words.some((t) => failingFigures(t, facts, true).length)) return null;
  const declared = rows.flatMap((r) =>
    r.cells.flatMap((c) => {
      if (!("ref" in c)) return [];
      const f = facts.figures.get(c.ref)!;
      return [
        {
          ref: c.ref,
          label: r.label,
          ...(f.period ? { period: f.period } : {}),
          quote: f.sentence,
        },
      ];
    })
  );
  return { block, facts: declared };
}

/**
 * A slide that cannot pass its checks, in the forms it can take, best first (never drop a slide: CEO 19 Oct, ruling c).
 * Its headline (without a failing figure's clause, else the material's closest whole short sentence no slide shows)
 * over its row's own evidence, shown once in the deck:
 *
 *   1. a table of its material no slide has drawn: the figures are the table, drawn as the ordinary table block with
 *      its source, not the commentary around it (c-dd07: the AI Index table, not its notes); never a table any string
 *      of which holds a figure the checks fail (tableOf), and never one drawn on an earlier slide;
 *   2. two to four whole sentences of its material no slide shows: those of the items it was planned from first, then
 *      those of items no other slide was planned from, sharing most words with the headline first, in the material's
 *      order; a thin row tops up with its whole long sentences and its tables' rows;
 *   3. one such sentence: that sentence as the one card (one statement needs no second);
 *   4. two sentences of items other slides were planned from, when it has none of its own;
 *   5. its closest sentences even where another slide shows them (a sentence twice before a slide missing);
 *   6. a row with no material at all: its headline as the one line.
 *
 * Every sentence is taken only when no figure in it fails. Never a label, a link or a sentence cut short, and never the
 * headline printed again under itself while the row has any sentence (c-dd04/2, walk 10 Nov slide 6: the first card
 * was the headline). The caller checks each form and keeps the first that passes, else the first sentence form drawn
 * (salvageSlide).
 */
export function fallbackSlides(
  planned: FallbackPlan,
  items: readonly FactItem[],
  facts: Facts,
  shown: Partial<DeckShown> = {}
): Fallback[] {
  const seen = new Set([...(shown.lines ?? [])].map(lineKey));
  const tablesShown = shown.tables ?? new Set<string>();
  const others = shown.others ?? new Set<string>();
  const named = items.filter((i) => planned.from.includes(i.id));
  const free = items.filter((i) => !named.includes(i) && !others.has(i.id));
  const claimed = items.filter((i) => !named.includes(i) && others.has(i.id));
  const ordered = [...named, ...free, ...claimed];
  const place = new Map(items.map((it, k) => [it.id, k]));
  const about = aboutWords(planned.headline);
  type Line = { x: string; id: string; at: number; score: number };
  const linesOf = (list: readonly FactItem[], read: (it: FactItem) => string[]): Line[] =>
    list
      .flatMap((it) =>
        read(it).map((x, k) => ({ x, id: it.id, at: (place.get(it.id) ?? 0) * 1000 + k, score: 0 }))
      )
      .filter((s) => !failingFigures(s.x, facts, true).length)
      .map((s) => ({ ...s, score: [...aboutWords(s.x)].filter((w) => about.has(w)).length }))
      .sort((a, z) => z.score - a.score || a.at - z.at);
  const sentences = (list: readonly FactItem[], max = POINT_WORDS) =>
    linesOf(list, (it) => sentencesOf(it, facts, max));
  const short = sentences(ordered)
    .filter((s) => !seen.has(lineKey(s.x)))
    .map((s) => s.x.replace(/[.!?]+$/, ""))
    .find((x) => wordsIn(x) <= 18);
  const headline = headlineWithout(planned.headline, facts) ?? short ?? facts.title;
  const notHeadline = (s: Line) => lineKey(s.x) !== lineKey(headline);
  const fresh = (s: Line) => notHeadline(s) && !seen.has(lineKey(s.x));
  const slide = (blocks: unknown[], from: string[], extra: Record<string, unknown> = {}) => ({
    skeleton: "full",
    headline,
    blocks,
    ...extra,
    from: [...new Set(from)],
  });
  const pointsOf = (lines: Line[], first: string[] = []): Fallback => {
    const inOrder = [...lines].sort((a, z) => a.at - z.at);
    const texts = [...first, ...inOrder.map((s) => s.x)];
    return {
      slide: slide(
        [
          {
            type: "points",
            items: texts.map((text) => ({ heading: "", text })),
            // One sentence is one card: only this fallback may draw a single point (the design library's checks).
            ...(texts.length === 1 ? { fallback: true } : {}),
          },
        ],
        inOrder.map((s) => s.id)
      ),
      lines: [headline, ...texts],
    };
  };
  const tableSlide = (it: FactItem): Fallback | null => {
    const t = tableOf(it, facts, planned.focus);
    return t
      ? { slide: slide([t.block], [it.id], { facts: t.facts }), lines: [headline], table: it.id }
      : null;
  };
  const tables = [...named, ...free].filter((i) => /\.t\d+$/.test(i.id));

  // Each line once, by lineKey: a sentence can sit in two lists (a short one is also a long one).
  const once = (list: Line[]) =>
    list.filter((s, k) => list.findIndex((x) => lineKey(x.x) === lineKey(s.x)) === k);
  // Its own sentences no slide shows, then those of items no other slide was planned from, up to four; a thin row tops
  // up with its whole long sentences and its tables' rows. Sentences of items other slides were planned from are left to
  // them while this slide has its own sentence or table.
  const chosen = once([...sentences(named), ...sentences(free)].filter(fresh)).slice(0, 4);
  const notChosen = (s: Line) => fresh(s) && !chosen.some((c) => lineKey(c.x) === lineKey(s.x));
  const more = once(
    [...sentences([...named, ...free], 60), ...linesOf([...named, ...free], tableLines)].filter(
      notChosen
    )
  );
  while (chosen.length < 2 && more.length) chosen.push(more.shift()!);
  const theirs = once(
    [...sentences(claimed), ...sentences(claimed, 60), ...linesOf(claimed, tableLines)].filter(
      notChosen
    )
  );

  const one = chosen.length === 1 ? chosen[0]! : null;
  const forms: (Fallback | null)[] = [
    ...tables.filter((t) => !tablesShown.has(t.id)).map((t) => tableSlide(t)),
    chosen.length >= 2 ? pointsOf(chosen) : null,
    one ? pointsOf([one]) : null,
    !chosen.length && theirs.length >= 2 ? pointsOf(theirs.slice(0, 2)) : null,
  ];
  // The last resorts: sentences another slide shows, before a slide that is never drawn; the headline as its one line
  // only for a row with no sentence at all.
  // Lines a slide already shows go first, so a sentence another fallback slide has not shown yet stays its own.
  const all = once([...sentences(ordered), ...sentences(ordered, 60)].filter(notHeadline));
  const again = [
    ...all.filter((s) => seen.has(lineKey(s.x))),
    ...all.filter((s) => !seen.has(lineKey(s.x))),
  ].slice(0, 2);
  forms.push(again.length ? pointsOf(again) : pointsOf([], [headline]));
  return forms.filter((f): f is Fallback => !!f);
}

/**
 * The fallback slide in its first form (fallbackSlides), for a caller that does not check its forms: the headline
 * settle takes its headline (make.ts). `taken`: lines other slides already carry.
 */
export function fallbackSlide(
  planned: FallbackPlan,
  items: readonly FactItem[],
  facts: Facts,
  taken: ReadonlySet<string> = new Set()
): Record<string, unknown> {
  return fallbackSlides(planned, items, facts, { lines: new Set(taken) })[0]!.slide;
}
