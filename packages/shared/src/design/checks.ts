/**
 * What code checks before it draws a storyboard (DESIGN-LIBRARY §8.4). Pure.
 *
 *   V1  schema (zod), skeleton ↔ block count, each block fits its region
 *   V2  every ref exists in the section; every worked-out figure computes (derive.ts)
 *   V3  no figures typed outside refs (years and period codes are words)
 *   V4  no number to check in a headline or so-what
 *   V5  each block's data shape (counts, one measure, ordered periods, a donut's whole; a table
 *       holds figures and is not mostly empty cells)
 *   V6  every text fits its measured space in the standard theme (the layout measures it)
 *   V7  icons in the list (else left out); table ids exist; each table drawn once
 *   V8  coverage: the slides' `from` and `unused` account for every paragraph and table;
 *       a missing one goes to the nearest slide's notes
 *
 * The design stage (apps/api/src/design) repairs a failing slide once; a slide that still fails,
 * or that it marked plain (`PlainSlideSchema`), is drawn from today's pure-code layout for its
 * content, with the reason. The report is never blocked.
 */

import {
  type ResolvedSlide,
  Resolver,
  resolveSlide,
  wordsOfSlide,
  numsOf,
  plainOf,
  type BlockData,
  type Failure,
  type SectionContext,
} from "./resolve.js";
import { strayFigures } from "./figures.js";
import {
  layoutSlide,
  regionsOf,
  twoRegions,
  type LayoutContext,
  type SlideLayout,
} from "./layout.js";
import { SHAPE, fitsRegion } from "./library.js";
import { sameKind, type Resolved } from "./numbers.js";
import {
  PlainSlideSchema,
  SlideSchema,
  StoryboardSchema,
  issueText,
  type Slide,
} from "./storyboard.js";
import type { RegionId } from "./geometry.js";
import { dateOrder } from "./resolve.js";
import { isPeriodLabel } from "./charts.js";

export interface SlideCheck {
  index: number;
  /** Passed every check: drawn as designed. */
  ok: boolean;
  /** What failed (the first is the reason shown). */
  failures: Failure[];
  /** What code handled without failing the slide (an icon left out, a note added). */
  notes: string[];
  slide: Slide | null;
  resolved: ResolvedSlide | null;
  layout: SlideLayout | null;
  /** The paragraphs and tables the slide draws on, and any V8 added to its notes. */
  from: string[];
  notesFrom: string[];
}

export interface StoryboardCheck {
  section: string;
  /** The storyboard's frame failed (no slide can be read): why. */
  frameError: string | null;
  lede: ResolvedSlide["headline"] | null;
  /** Why the lede was left off the opener, when it was. */
  ledeError?: string;
  slides: SlideCheck[];
  unused: string[];
  /** Paragraphs and tables no slide and no `unused` accounts for (V8), before they went to notes. */
  missing: string[];
}

export interface CheckInput {
  storyboard: unknown;
  context: SectionContext;
  /** The section's paragraph and table ids in order ("p1", …, "t1", …); empty for the summary. */
  contentIds: readonly string[];
  /** The layout's context (pages may be provisional: they do not change what fits). */
  layout: LayoutContext;
  /** The opener's extras when they come apart from the storyboard (`openers.json`). */
  opener?: { lede?: string; picture?: string } | null;
  /** Names with a number in them that the slide's own material uses as labels ("S&P 500", figures labelNames). */
  names?: readonly string[];
}

/** A table cell that holds nothing: blank, a dash, or words that say the value is missing. */
const EMPTY_CELL = /^\s*(?:[—–-]+|n\/?a|not (?:given|available|stated|found)|none|unknown)?\s*$/i;

/** A table cell that is only a mark, not words from the sources: a rating word, yes/no, a tick or
 *  a cross, "Listed". The design never sees a rating Moe made (those go on the ratings page), so
 *  such a cell is the model's own mark. */
const MARK_CELL =
  /^\s*(?:high|medium|low|yes|no|y|n|listed|not listed|included|present|absent|[✓✔✗✘×xX])\s*$/i;

const inRange = (n: number, [lo, hi]: readonly [number, number]) => n >= lo && n <= hi;

function measureCheck(values: (Resolved | null | undefined)[], what: string, out: Failure[]) {
  const vs = values.filter((v): v is Resolved => !!v);
  const first = vs[0];
  // A range ("3¾–4%") is two values: a bar, point or part drawn for it would show one end as the figure.
  const range = vs.find((v) => v.range);
  if (range)
    out.push({
      check: "V5",
      reason: `${what}: ${range.text} is a range, and a chart draws one value for it (use a table or tiles)`,
    });
  if (first && vs.some((v) => !sameKind(first, v)))
    out.push({
      check: "V5",
      reason: `${what} mixes measures (${first.text} and ${vs.find((v) => !sameKind(first, v))!.text} count different things)`,
    });
}

function orderedPeriods(labels: readonly string[], what: string, out: Failure[]) {
  if (!labels.every(isPeriodLabel)) return;
  const orders = labels.map((l) => dateOrder(l)!);
  if (orders.some((o, i) => i > 0 && o <= orders[i - 1]!))
    out.push({ check: "V5", reason: `${what}: periods are not in time order` });
  const basis = new Set(
    labels.map((l) => (/^FY/i.test(l) ? "FY" : /^CY/i.test(l) ? "CY" : "year"))
  );
  if (basis.size > 1)
    out.push({ check: "V5", reason: `${what}: fiscal and calendar years are mixed` });
}

/** V5: the block's data has the shape its drawing needs, in the region it sits in. */
export function shapeCheck(d: BlockData, region: RegionId): Failure[] {
  const out: Failure[] = [];
  const bad = (reason: string) => out.push({ check: "V5", reason });
  switch (d.type) {
    case "column": {
      const s = SHAPE.column;
      if (!inRange(d.series.length, s.series))
        bad(`Columns take 1 to 3 series, not ${d.series.length}`);
      if (!inRange(d.categories.length, s.points))
        bad(
          `Columns take 2 to 12 points, not ${d.categories.length}${d.categories.length > 12 ? " (use a line)" : ""}`
        );
      if (d.series.some((sr) => sr.values.some((v) => !v)))
        bad("A column has no value for every point");
      const long = d.categories.find((c) => c.length > s.labelChars);
      if (long) bad(`Column label "${long}" is longer than 16 characters (use bar_ranked)`);
      measureCheck(
        d.series.flatMap((sr) => sr.values),
        "The columns",
        out
      );
      orderedPeriods(d.categories, "The columns", out);
      break;
    }
    case "bar_ranked":
      if (!inRange(d.items.length, SHAPE.bar_ranked.items))
        bad(`Ranked bars take 2 to 12 items, not ${d.items.length}`);
      if (d.items.length >= 2 && d.items.every((i) => isPeriodLabel(i.label)))
        bad("The bars are periods in time order (use column)");
      measureCheck(
        d.items.map((i) => i.value),
        "The bars",
        out
      );
      break;
    case "stacked":
      if (!inRange(d.labels.length, SHAPE.stacked.labels))
        bad(`Stacked bars take 2 to 10 bars, not ${d.labels.length}`);
      if (!inRange(d.series.length, SHAPE.stacked.series))
        bad(`Stacked bars take 2 to 6 parts, not ${d.series.length}`);
      if (d.series.some((sr) => sr.values.length !== d.labels.length || sr.values.some((v) => !v)))
        bad("A part has no value for every bar");
      if (d.series.some((sr) => sr.values.some((v) => v && v.value < 0)))
        bad("A stacked part is below zero");
      measureCheck(
        d.series.flatMap((sr) => sr.values),
        "The stacked bars",
        out
      );
      orderedPeriods(d.labels, "The stacked bars", out);
      break;
    case "line": {
      if (!inRange(d.series.length, SHAPE.line.series))
        bad(`A line chart takes 1 to 4 series, not ${d.series.length}`);
      if (!inRange(d.labels.length, SHAPE.line.points))
        bad(
          `A line needs 5 to 40 points, not ${d.labels.length}${d.labels.length < 5 ? " (use column)" : ""}`
        );
      if (region === "two_thirds" && d.labels.length > 24)
        bad("More than 24 points need the full width");
      if (d.series.some((sr) => sr.values.some((v) => !v)))
        bad("A line has no value for every point");
      measureCheck(
        d.series.flatMap((sr) => sr.values),
        "The lines",
        out
      );
      orderedPeriods(d.labels, "The lines", out);
      break;
    }
    case "donut": {
      const s = SHAPE.donut;
      if (!inRange(d.parts.length, s.parts))
        bad(`A donut takes 2 to 5 parts, not ${d.parts.length} (use bar_ranked)`);
      measureCheck(
        d.parts.map((x) => x.value),
        "The donut",
        out
      );
      const vals = d.parts.map((x) => x.value.value);
      const sum = vals.reduce((a, b) => a + b, 0);
      const first = d.parts[0]?.value;
      const percent = !!first && first.measure !== "pp" && first.measure.percent;
      if (first && !percent)
        bad("The donut's parts are levels: code cannot check they make a whole (use bar_ranked)");
      if (percent && Math.abs(sum - 100) > 100 * s.tolerance)
        bad(`The donut's parts add to ${sum.toFixed(1)}%, not 100%`);
      const small = d.parts.find((x) => sum > 0 && x.value.value / sum < s.minShare);
      if (small) bad(`"${small.label}" is under 5% of the whole (use bar_ranked)`);
      if (d.parts.some((x) => x.value.rate)) bad("A donut cannot show rates of change");
      break;
    }
    case "waterfall":
      if (!inRange(d.steps.length, SHAPE.waterfall.steps))
        bad(`A waterfall takes 2 to 8 steps, not ${d.steps.length}`);
      measureCheck(
        [d.start.value, ...d.steps.map((x) => x.value), d.end?.value],
        "The waterfall",
        out
      );
      break;
    case "scatter":
      if (!inRange(d.items.length, SHAPE.scatter.items))
        bad(`A scatter takes 4 to 12 items, not ${d.items.length}`);
      measureCheck(
        d.items.map((i) => i.x),
        "The x values",
        out
      );
      measureCheck(
        d.items.map((i) => i.y),
        "The y values",
        out
      );
      measureCheck(
        d.items.map((i) => i.size),
        "The sizes",
        out
      );
      break;
    case "area":
      if (!inRange(d.labels.length, SHAPE.area.labels))
        bad(`Stacked areas take 3 to 20 periods, not ${d.labels.length}`);
      if (!inRange(d.series.length, SHAPE.area.series))
        bad(`Stacked areas take 2 to 5 parts, not ${d.series.length}`);
      if (d.series.some((sr) => sr.values.length !== d.labels.length || sr.values.some((v) => !v)))
        bad("A part has no value for every period");
      if (d.series.some((sr) => sr.values.some((v) => v && v.value < 0)))
        bad("A stacked part is below zero");
      measureCheck(
        d.series.flatMap((sr) => sr.values),
        "The stacked areas",
        out
      );
      orderedPeriods(d.labels, "The stacked areas", out);
      break;
    case "combo":
      if (!inRange(d.labels.length, SHAPE.combo.labels))
        bad(`A combo takes 2 to 12 periods, not ${d.labels.length}`);
      if (!inRange(d.bars.length, SHAPE.combo.bars))
        bad(`A combo takes 1 or 2 column series, not ${d.bars.length}`);
      if ([...d.bars, d.line].some((sr) => sr.values.length !== d.labels.length))
        bad("A series has no value for every period");
      if (d.bars.some((sr) => sr.values.some((v) => v && v.value < 0)))
        bad("A combo's column is below zero (use columns alone)");
      measureCheck(
        d.bars.flatMap((sr) => sr.values),
        "The columns",
        out
      );
      measureCheck(d.line.values, "The line", out);
      orderedPeriods(d.labels, "The combo", out);
      break;
    case "table": {
      const s = SHAPE.table;
      if (!inRange(d.rows.length, s.rows)) bad(`A table takes 2 to 8 rows, not ${d.rows.length}`);
      const total = d.columns.length + 1;
      if (total > s.columns[region])
        bad(
          `The table has ${total} columns; ${region.replace("_", " ")} holds ${s.columns[region]}`
        );
      if (d.rows.some((r) => r.cells.length !== d.columns.length))
        bad("A table row has a different number of cells than the columns");
      for (const r of d.rows)
        for (const c of r.cells)
          if (
            c.kind === "text" &&
            plainOf(c.text).split(/\s+/).filter(Boolean).length > s.textWords
          )
            bad(`A table cell in "${r.label}" has more than 6 words`);
      // A table of mostly empty cells is never drawn. One with no figure is drawn only when its
      // cells are words from the sources: not marks (a "High / High" grid from one sentence, a
      // "Listed / —" grid). Thin sections get no table at all: they never reach the design.
      const cells = d.rows.flatMap((r) => r.cells);
      const figures = cells.filter(
        (c) => c.kind === "num" || (c.kind === "text" && numsOf(c.text).length > 0)
      ).length;
      const empty = cells.filter(
        (c) => c.kind === "text" && EMPTY_CELL.test(plainOf(c.text))
      ).length;
      const marks = cells.filter(
        (c) =>
          c.kind === "rating" ||
          c.kind === "trend" ||
          (c.kind === "text" && MARK_CELL.test(plainOf(c.text)))
      ).length;
      if (empty * 2 > cells.length)
        bad(`${empty} of the table's ${cells.length} cells are empty (use points or a chart)`);
      else if (cells.length && figures === 0 && marks > 0)
        bad(
          `A table with no figure holds words from the sources, not marks: ${marks} of its cells are only a rating, a yes/no or a tick (use points)`
        );
      break;
    }
    case "kpi_tiles": {
      if (!inRange(d.tiles.length, SHAPE.kpi_tiles.tiles))
        bad(`KPI tiles take 2 to 6 tiles, not ${d.tiles.length}`);
      const keys = d.tiles.map((t) => t.value.key).filter(Boolean);
      const twice = keys.find((k, i) => keys.indexOf(k) !== i);
      if (twice)
        bad(
          `Two tiles show the same figure (${d.tiles.find((t) => t.value.key === twice)!.value.text})`
        );
      break;
    }
    case "points":
      // The slide maker's fallback only (salvage.ts): a row whose material gives one sentence shows it as one card,
      // never with its headline printed again as a second.
      if (d.fallback && d.items.length === 1) break;
      if (!inRange(d.items.length, SHAPE.points.items))
        bad(`Points take 2 to 6 items, not ${d.items.length}`);
      if (region === "half" && d.items.length > SHAPE.points.halfMax)
        bad("A half-width list holds 3 points");
      break;
    case "two_sided":
      for (const [name, side] of [
        ["left", d.left],
        ["right", d.right],
      ] as const) {
        if (!inRange(side.items.length, SHAPE.two_sided.perSide))
          bad(`The ${name} side takes 2 to 5 items, not ${side.items.length}`);
        const withImpact = side.items.filter((i) => i.impact).length;
        if (withImpact && withImpact !== side.items.length)
          bad(`Impact is given for some ${name} items only`);
      }
      break;
    case "timeline":
      if (!inRange(d.events.length, SHAPE.timeline.events))
        bad(`A timeline takes 3 to 8 events, not ${d.events.length}`);
      if (region === "two_thirds" && d.events.length > SHAPE.timeline.twoThirdsMax)
        bad("More than 5 events need the full width");
      for (const e of d.events)
        if (Number.isNaN(e.order)) bad(`"${e.date}" is not a date code can place`);
      break;
    case "flow":
      if (!inRange(d.stages.length, SHAPE.flow.stages))
        bad(`A flow takes 3 to 6 stages, not ${d.stages.length}`);
      if (region === "two_thirds" && d.stages.length > SHAPE.flow.twoThirdsMax)
        bad("More than 4 stages need the full width");
      break;
    case "matrix_2x2":
      if (!!d.x !== !!d.y) bad("A 2x2 names both axes or neither");
      if (d.quadrants.some((q) => q.items.length > SHAPE.matrix_2x2.perQuadrant[1]))
        bad("A quadrant holds at most 4 items");
      break;
    case "profile":
      if (!inRange(d.figures.length, SHAPE.profile.figures))
        bad(`A profile takes 1 to 4 figures, not ${d.figures.length}`);
      if (!inRange(d.facts.length, SHAPE.profile.facts))
        bad(`A profile takes 1 to 4 facts, not ${d.facts.length}`);
      break;
  }
  return out;
}

/** V1 beyond the schema: skeleton ↔ blocks, counts, and each block in a region it fits. */
function skeletonCheck(s: Slide, summary: boolean): Failure[] {
  const out: Failure[] = [];
  const bad = (reason: string) => out.push({ check: "V1", reason });
  if (summary && s.skeleton !== "summary") bad("The executive summary uses the summary skeleton");
  if (!summary && s.skeleton === "summary")
    bad("The summary skeleton is for the executive summary only");
  const want = { panel: 1, full: 1, two: 2, summary: 1 }[s.skeleton];
  if (s.blocks.length !== want)
    bad(`A ${s.skeleton} slide takes ${want} block${want > 1 ? "s" : ""}, not ${s.blocks.length}`);
  if (s.skeleton === "panel" && !inRange(s.takeaways?.length ?? 0, [2, 4]))
    bad(`A panel slide takes 2 to 4 takeaways, not ${s.takeaways?.length ?? 0}`);
  if (s.skeleton === "summary") {
    // What the layout can draw. The prompt asks for 4-5 findings and 3-4 tiles; a summary one
    // short of that is still a summary, and better than none.
    if (!inRange(s.findings?.length ?? 0, [3, 5]))
      bad(`The summary takes 3 to 5 findings, not ${s.findings?.length ?? 0}`);
    const b = s.blocks[0];
    if (b && b.type !== "kpi_tiles") bad("The summary's block is kpi_tiles");
    if (b?.type === "kpi_tiles" && !inRange(b.tiles.length, [2, 4]))
      bad(`The summary takes 2 to 4 tiles, not ${b.tiles.length}`);
  }
  if (
    s.skeleton === "two" &&
    s.blocks.length === 2 &&
    !twoRegions(s.blocks[0]!.type, s.blocks[1]!.type)
  )
    bad(`${s.blocks[0]!.type} and ${s.blocks[1]!.type} do not fit side by side`);
  const regions = regionsOf({ skeleton: s.skeleton, blocks: s.blocks as unknown as BlockData[] });
  s.blocks.forEach((b, i) => {
    const r = regions?.[i];
    if (r && !fitsRegion(b.type, r))
      out.push({
        check: "V1",
        reason: `${b.type} does not fit ${r.replace("_", " ")} (the ${s.skeleton} skeleton's space)`,
        block: i,
      });
  });
  return out;
}

/** Nearest slide for a missing id: the slide whose own ids sit closest to it (V8). */
function nearest(id: string, slides: readonly { from: string[] }[]): number {
  const kind = id[0];
  const n = Number(id.slice(1));
  let best = 0;
  let dist = Infinity;
  slides.forEach((s, i) => {
    for (const f of s.from) {
      if (f[0] !== kind) continue;
      const d = Math.abs(Number(f.slice(1)) - n);
      if (d < dist) [best, dist] = [i, d];
    }
  });
  return best;
}

export function checkStoryboard(input: CheckInput): StoryboardCheck {
  const summary = input.context.section === "summary";
  const frame = StoryboardSchema.safeParse(input.storyboard);
  const out: StoryboardCheck = {
    section: input.context.section,
    frameError: null,
    lede: null,
    slides: [],
    unused: [],
    missing: [],
  };
  if (!frame.success) {
    out.frameError = `The storyboard does not match the schema (${issueText(frame.error)})`;
    return out;
  }
  const sb = frame.data;
  if (sb.section !== input.context.section) {
    out.frameError = `The storyboard is for "${sb.section}", not "${input.context.section}"`;
    return out;
  }
  out.unused = sb.unused ?? [];
  // The lede follows the headline's rules: refs that resolve, no typed figure, nothing to check.
  const ledeText = sb.opener?.lede ?? input.opener?.lede;
  if (ledeText) {
    const r = new Resolver(input.context);
    const lede = r.text(ledeText, "Lede");
    if (
      !r.failures.length &&
      !strayFigures(ledeText, input.names).length &&
      !numsOf(lede).some((x) => x.check)
    )
      out.lede = lede;
    else
      out.ledeError =
        r.failures[0]?.reason ?? "The lede types a figure or states a number to check";
  }
  const usedTables = new Map<string, number>();
  const known = new Set(input.contentIds);
  sb.slides.forEach((raw, index) => {
    const check: SlideCheck = {
      index,
      ok: false,
      failures: [],
      notes: [],
      slide: null,
      resolved: null,
      layout: null,
      from: [],
      notesFrom: [],
    };
    out.slides.push(check);
    // A slide the design stage marked plain: shown as the plain slides of its content.
    const plain = PlainSlideSchema.safeParse(raw);
    if (plain.success) {
      check.from = plain.data.from.filter((id) => summary || known.has(id));
      check.failures.push(plain.data.plain);
      return;
    }
    const parsed = SlideSchema.safeParse(raw);
    if (!parsed.success) {
      check.failures.push({
        check: "V1",
        reason: `The slide does not match the schema (${issueText(parsed.error)})`,
      });
      return;
    }
    const s = parsed.data;
    check.slide = s;
    check.from = s.from;
    if (summary ? index > 0 : index >= 6)
      check.failures.push({
        check: "V1",
        reason: summary ? "The executive summary is one slide" : "A section holds at most 6 slides",
      });
    check.failures.push(...skeletonCheck(s, summary));
    for (const id of s.from)
      if (!known.has(id) && !summary)
        check.notes.push(`${id} is not a paragraph or table of this section.`);
    const r = new Resolver(input.context);
    const resolved = resolveSlide(r, s);
    check.resolved = resolved;
    check.failures.push(...r.failures.filter((f) => f.check === "V2"));
    // V3: figures typed as words.
    for (const w of wordsOfSlide(s)) {
      const stray = strayFigures(w.text, input.names);
      if (stray.length)
        check.failures.push({
          check: "V3",
          reason: `${w.where} types a figure: ${stray.map((x) => `"${x}"`).join(", ")}`,
          ...(w.block === undefined ? {} : { block: w.block }),
        });
    }
    // V4: numbers to check stay out of the headline and the so-what.
    const doubtful = [
      ...numsOf(resolved.headline),
      ...(resolved.sowhat ? numsOf(resolved.sowhat) : []),
    ].filter((n) => n.check);
    if (doubtful.length)
      check.failures.push({
        check: "V4",
        reason: `The headline or so-what states ${doubtful.map((n) => n.text).join(", ")}, a number to check`,
      });
    // V5: data shapes, in the regions the skeleton gives.
    const regions = regionsOf(resolved);
    resolved.blocks.forEach((b, i) => {
      if (regions?.[i])
        check.failures.push(...shapeCheck(b, regions[i]!).map((f) => ({ ...f, block: i })));
    });
    check.failures.push(...r.failures.filter((f) => f.check === "V5"));
    // V7: table ids exist (resolver), each table drawn once.
    check.failures.push(...r.failures.filter((f) => f.check === "V7"));
    s.blocks.forEach((b) => {
      if (!("from_table" in b) || !b.from_table) return;
      const at = usedTables.get(b.from_table);
      if (at !== undefined && at !== index)
        check.failures.push({
          check: "V7",
          reason: `${b.from_table} is already drawn on slide ${at + 1}`,
        });
      else usedTables.set(b.from_table, index);
    });
    check.notes.push(...r.notes);
    // V6: lay it out and measure (only when the data can be drawn at all).
    if (
      !check.failures.some((f) => f.check === "V1" || f.check === "V5" || f.check === "V7") &&
      resolved.blocks.length === s.blocks.length
    ) {
      const layout = layoutSlide(resolved, input.layout);
      check.layout = layout;
      for (const o of layout.overflow) check.failures.push({ check: "V6", reason: o });
      check.notes.push(...layout.notes);
    }
    check.ok = check.failures.length === 0;
  });
  // V8: coverage. A paragraph or table no slide draws on and `unused` does not list goes to the
  // notes of the slide nearest it.
  const covered = new Set([...out.unused, ...out.slides.flatMap((s) => s.from)]);
  out.missing = input.contentIds.filter((id) => !covered.has(id));
  for (const s of out.slides) s.notesFrom = [...s.from];
  if (out.slides.length)
    for (const id of out.missing) {
      const i = nearest(id, out.slides);
      out.slides[i]!.notesFrom.push(id);
      out.slides[i]!.notes.push(`${id} was on no slide: added to this slide's notes.`);
    }
  return out;
}
