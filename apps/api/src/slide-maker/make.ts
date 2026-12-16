/**
 * The slide maker: facts in, a checked slide plan out, and from that one plan the preview and the PowerPoint.
 *
 *   plan     the agreed outline is the deck: one slide per row, in the row's order, the row's title its headline. One
 *            call plans up to 15 rows (each slide's exhibit and the facts it draws on, from its row's sources only); a
 *            longer outline is planned in runs of rows, all at once.
 *   fill     one call per slide, all at once, each seeing only its own facts and its blocks' skills.
 *   check    per slide: the design library's V1–V8, trace and tie (checks.ts); then the whole set: one value per
 *            thing, one leader, the summary's figures shown in the body. What code can mend it mends (heal).
 *   fix      failing slides go back with their failures, all at once; at most 3 rounds in all, the visual review's
 *            round included. A slide still failing after that is left out and the handover says so.
 *   draw     code lays every slide out (one layout for both outputs): the preview goes out first, then the .pptx.
 *   look     the .pptx rendered in batches and reviewed in batches, in parallel; what the review flags gets a fix
 *            round when one is left, and only the changed pages are drawn and looked at again.
 *
 * One model route (moe-next/llm.ts: Together, Fireworks); DeepSeek V4 Pro writes. Every step's time and cost is
 * logged in `timings`.
 */
import { callLabel } from "../moe-next/call-capture.js";
import {
  BLOCK_TYPES,
  cleanWords,
  healSlide,
  layoutCover,
  slideStub,
  type BlockType,
  type DesignPalette,
  type SlideLayout,
} from "@simplesurface/shared/design";
import { readFigures } from "@simplesurface/shared/figures";
import { readerPhrase } from "@simplesurface/shared";
import {
  JSONReplyError,
  listPriceInputTokens,
  type CallResult,
  type Msg,
} from "../moe-next/llm.js";
import { defineNumber, defineTable, fill as fillIn } from "../moe-content/store.js";
import {
  DEFAULT_TIER,
  MODELS,
  modelFor,
  primaryPriceOf,
  type ModelKey,
} from "../moe-next/models.js";
import {
  checkDesign,
  checkSlide,
  consistencyFailures,
  labelled,
  refsIn,
  type SlidePlace,
  type SlideResult,
} from "./checks.js";
import { causeOf, removedNote, type Removed, type Repaired } from "./causes.js";
import { lookOf, paletteOf } from "./theme.js";
import { messageKindOf, mismatchedSlides } from "./message-blocks.js";
import { comparisonDoubts, fixRatioWords, plainLine, type DeclaredFact } from "./claims.js";
import { dropUnsupported, mendSlide, shorter, stripInternalRefs } from "./mend.js";
import {
  factsDigest,
  inHeading,
  readFigure,
  readFacts,
  untracedInAnswer,
  type FactItem,
  type Facts,
  type FactsInput,
} from "./facts.js";
import { buildPptx, type PptxPage } from "./pptx.js";
import {
  fillMessages,
  maxSlidesPerCall,
  outlineMessages,
  repairMessages,
  type OutlineRow,
  type PlannedSlide,
} from "./prompts.js";
import { thinOfFilledSlide, verifyLabPlan } from "../template-reader/lab-template.js";
import { frameSections } from "../template-reader/template-frame.js";
import {
  checkPicks,
  gradeByPick,
  labLibraryPrompt,
  libraryOf,
} from "../template-reader/lab-structure.js";
import {
  donutToBars,
  headlineFits,
  rewriteKeeps,
  rewriteMessages,
  rewrittenLine,
  substituteTypedFigures,
  typedWords,
  widerItems,
} from "./repair.js";
import {
  failingFigures,
  fallbackSlide,
  headlineWithout,
  lineKey,
  removeLabelled,
  salvageSlide,
  wordsShown,
  type DeckShown,
  type Rechecked,
} from "./salvage.js";
import { chartFromTable, sourcedTable } from "./table-chart.js";
import { designKit, type DesignKit } from "./skills.js";
import { designCheckOf, notRun, rankFindings } from "./design-check.js";
import type {
  CheckRecord,
  DesignCheck,
  DesignFinding,
  MakeResult,
  MakerDeps,
  PlanSlide,
  PreviewPage,
  SlidePlan,
  StepTiming,
  Untraced,
} from "./types.js";

/** The writer: one planning model on the one route (moe-next/models.ts). The casual tier's pick; a job on another
 *  tier passes its own through MakerDeps.slideModel. */
export const defaultSlideModel = (): ModelKey => modelFor(DEFAULT_TIER, "slides");

export const SLIDE_STEPS = [
  "Reading the sources",
  "Planning the slides",
  "Writing the slides",
  "Checking every figure against its source",
  "Looking at the finished slides",
];

/** At most this many rounds of fixes after the first fill (code checks and the visual review together). */
export const MAX_ROUNDS = 3;
export const maxRounds = defineNumber("setting:slides.max_rounds", MAX_ROUNDS);
/** Calls in flight at once (fills, repairs, section plans). */
const PARALLEL = 12;
export const slidesParallel = defineNumber("setting:slides.parallel", PARALLEL);
/** Characters of facts a planning call reads (the fill calls read their own facts in full). */
const DIGEST_CHARS = 60_000;
const digestChars = defineNumber("setting:slides.digest_chars", DIGEST_CHARS);
const MAX_TOKENS = { section: 4_000, fill: 2_400 } as const;
const sectionTokens = defineNumber("setting:slides.section_tokens", MAX_TOKENS.section);
export const fillTokens = defineNumber("setting:slides.fill_tokens", MAX_TOKENS.fill);
/** Pages per render batch and per review batch. */
const RENDER_BATCH = 10;
const renderBatch = defineNumber("setting:slides.render_batch", RENDER_BATCH);

/** A reasoning model's output allowance is this many times a slide's: the thinking comes out of it too. */
const REASONING_ROOM = 4;
const reasoningRoom = defineNumber("setting:slides.reasoning_room", REASONING_ROOM);

/** The time a set may take before the maker stops fixing and hands over what passes: 2 min + 8 s a slide. */
const timeCap = defineNumber("setting:slides.time_cap_ms", 120_000);
const timePerSlide = defineNumber("setting:slides.time_per_slide_ms", 8_000);
const timeCapMs = (pages: number) => timeCap() + timePerSlide() * pages;
/** The hard stop: this long past the cap no call is made, and what is written is handed over (a hung host cannot hold a
 *  set for ever). */
const hardStop = defineNumber("setting:slides.hard_stop_ms", 180_000);
export const hardTimeMs = (pages: number) => timeCapMs(pages) + hardStop();

/** The most words a title too long to fit its slide even wrapped is cut to, when no clause or tightening fits. */
const HEADLINE_WORDS = 18;
const headlineWords = defineNumber("setting:slides.headline_words", HEADLINE_WORDS);

/* ── Calls, timed and costed ───────────────────────────────────────── */

/** The job reached its cost or time limit: no more model calls (the slides already written are handed over). */
export class LimitStop extends Error {
  constructor(public why: "cost" | "time") {
    super(`${why} limit`);
  }
}

/** A call's own model and effort (the simpleslides path: its plan, write and fix roles). */
export type AskOpts = { model?: ModelKey; effort?: "low" | "medium" | "high" };

export class Tally {
  usd = 0;
  /** Set when a call was refused for the cost or time limit. */
  limitHit: "cost" | "time" | null = null;
  /** The wall-clock time after which no call is made (set by makeSlides from the set's size). */
  deadline: number | null = null;
  timings: StepTiming[] = [];
  private cur: StepTiming | null = null;
  private t0 = 0;
  constructor(private deps: MakerDeps) {}
  now = () => (this.deps.now ? this.deps.now() : Date.now());
  start(step: string) {
    this.end();
    this.t0 = this.now();
    this.cur = { step, ms: 0, usd: 0, calls: 0 };
  }
  end(note?: string) {
    if (!this.cur) return;
    this.cur.ms = this.now() - this.t0;
    if (note) this.cur.note = note;
    this.timings.push(this.cur);
    this.cur = null;
  }
  note(text: string) {
    if (this.cur) this.cur.note = this.cur.note ? `${this.cur.note}; ${text}` : text;
  }
  /** A cost that is not a model call of this tally's (the visual review), counted in the current step. */
  countUsd(usd: number, calls = 1) {
    if (!(usd > 0)) return;
    this.usd += usd;
    if (this.cur) {
      this.cur.usd += usd;
      this.cur.calls += calls;
    }
    this.deps.onSpend?.(usd);
  }
  count(calls: readonly CallResult[]) {
    const usd = calls.reduce((n, c) => n + c.usd, 0);
    this.usd += usd;
    if (this.cur) {
      this.cur.usd += usd;
      this.cur.calls += calls.length;
    }
    if (usd) this.deps.onSpend?.(usd);
  }
  /** "cost" or "time" once the job may make no more calls; null while it may. */
  limit(): "cost" | "time" | null {
    if (this.limitHit) return this.limitHit;
    if (this.deps.overBudget?.()) this.limitHit = "cost";
    else if (this.deadline !== null && this.now() > this.deadline) this.limitHit = "time";
    return this.limitHit;
  }
  /**
   * The most one call (as ask would make it) could cost: its input at list price (pictures at the list price's flat
   * count) and its whole output allowance, thinking room included, on the call's model. The simpleslides look-and-fix
   * loop asks before each round whether the round still fits under the job's cap.
   */
  worstUsd(messages: Msg[], maxTokens: number, opts?: AskOpts): number {
    const model = opts?.model ?? this.deps.slideModel ?? defaultSlideModel();
    const reasons = opts?.effort !== undefined || MODELS[model].lab === "openai";
    const out = reasons ? maxTokens * reasoningRoom() : maxTokens;
    const p = primaryPriceOf(model);
    return (listPriceInputTokens(messages) * p.in + out * p.out) / 1e6;
  }
  /**
   * One call. `opts` (the simpleslides path only) names the call's own model and effort: the effort goes to any lab, with
   * the reasoning model's room for its thinking. Without `opts` the call is exactly the .pptx maker's: the job's slides
   * model, and low effort for an OpenAI model only.
   */
  async ask(
    messages: Msg[],
    maxTokens: number,
    opts?: AskOpts
  ): Promise<{ data: unknown; text: string }> {
    if (this.deps.signal.aborted) throw new Error("stopped");
    const stop = this.limit();
    if (stop) throw new LimitStop(stop);
    const model = opts?.model ?? this.deps.slideModel ?? defaultSlideModel();
    // A reasoning model (the serious tier's) spends part of its output allowance thinking: at the default effort a slide's
    // 2,400 tokens go on the thinking and no slide comes back. Low effort, and room for the thinking beside the slide.
    const reasons = opts?.effort !== undefined || MODELS[model].lab === "openai";
    const effort = opts?.effort ?? "low";
    if (opts?.model && this.cur) this.cur.model = opts.model;
    try {
      // The Moe bench's record names the call by the step it is for ("slides plan", "slides fix round 2").
      const r = await callLabel(`slides ${this.cur?.step ?? "call"}`, () =>
        this.deps.model.chatJSON({
          model,
          messages,
          maxTokens: reasons ? maxTokens * reasoningRoom() : maxTokens,
          ...(reasons ? { effort } : {}),
          signal: this.deps.signal,
          timeoutMs:
            this.deadline === null
              ? 240_000
              : Math.max(5_000, Math.min(240_000, this.deadline - this.now())),
        })
      );
      this.count(r.calls);
      const text = r.calls.at(-1)?.message.content ?? JSON.stringify(r.data);
      return { data: r.data, text };
    } catch (e) {
      if (e instanceof JSONReplyError) this.count(e.calls);
      throw e;
    }
  }
}

/** Runs `fn` over `items`, at most `limit` at once, in order of results. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (x: T, i: number) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/* ── Reading what the model returned (ported from design/section.ts tidy) ── */

const REF = /^\{?\s*((?:[a-z0-9][a-z0-9-]*:)?n\d+)\s*\}?$/i;
const CALC = /^\{\s*(growth|cagr|pp|share|sum)\s+([^{}]+)\}$/i;

function numOf(v: unknown): unknown {
  if (typeof v === "string") {
    const m = REF.exec(v.trim());
    if (m) return { ref: m[1] };
    const c = CALC.exec(v.trim());
    if (c) return { calc: c[1]!.toLowerCase(), of: c[2]!.trim().split(/\s+/) };
    return v;
  }
  if (v && typeof v === "object" && "ref" in v && typeof (v as { ref: unknown }).ref === "string") {
    const m = REF.exec((v as { ref: string }).ref.trim());
    if (m) return { ...v, ref: m[1] };
  }
  return v;
}

const NUM_KEYS = new Set(["value", "x", "y", "size", "delta"]);

/** Nulls dropped (optional fields are absent, not null), figure slots read. */
export function tidy(v: unknown, key = ""): unknown {
  if (Array.isArray(v)) {
    if (key === "values") return v.map(numOf);
    if (key === "cells")
      return v.map((c) => {
        const n = numOf(c);
        return typeof n === "string" ? { text: n } : tidy(n);
      });
    return v.map((x) => tidy(x));
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === null || x === undefined) continue;
      out[k] = NUM_KEYS.has(k) ? tidy(numOf(x), k) : tidy(x, k);
    }
    return out;
  }
  return v;
}

/** A line's words, its refs as their figures written, lowercase, without the punctuation around them. */
const lineWords = (t: string, facts: Facts) =>
  t
    .replace(/\{([^{}]+)\}/g, (m, ref: string) => facts.figures.get(ref.trim())?.written ?? m)
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}%]+$/gu, ""))
    .filter(Boolean);

/**
 * The slide's headline is its outline row's, as settled before the fill (the analyst agreed it): a fill or fix never
 * changes it (tester trace 10 Nov, claim 2: fills dropped "the rate that applies is" and "in a day").
 */
function withHeadline(raw: unknown, headline: string): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  return { ...(raw as Record<string, unknown>), headline };
}

const SKELETONS = new Set(["panel", "full", "two", "summary"]);

export function plannedSlide(v: unknown, facts: Facts): PlannedSlide | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  // A planned headline is read by the typed-figure settle and the salvage before it is drawn: no link or citation mark
  // in it, or a citation's number would cost the headline a clause (design library cleanWords, as every fill).
  const headline = typeof o.headline === "string" ? cleanWords(o.headline.trim()) : "";
  const skeleton =
    typeof o.skeleton === "string" && SKELETONS.has(o.skeleton) ? o.skeleton : "panel";
  const blocks = (Array.isArray(o.blocks) ? o.blocks : [])
    .map((b) =>
      typeof b === "string"
        ? b
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : ""
    )
    .filter((b): b is BlockType => (BLOCK_TYPES as readonly string[]).includes(b));
  const messageKind = messageKindOf(o.message);
  const known = new Set(facts.items.map((i) => i.id));
  const from = (Array.isArray(o.from) ? o.from : []).filter(
    (x): x is string => typeof x === "string" && known.has(x)
  );
  // A planned slide is never discarded for a missing block name or headline: a slide that names no block known to the
  // design library is drawn as points (any facts fit them), and one that names no headline takes its focus or exhibit.
  const said = headline || [o.focus, o.exhibit].find((x) => typeof x === "string" && x.trim());
  const named = typeof said === "string" ? said.trim().split(/\s+/).slice(0, 18).join(" ") : "";
  if (!named) return null;
  const chosen: BlockType[] = blocks.length
    ? blocks
    : [skeleton === "summary" ? "kpi_tiles" : "points"];
  const followed =
    typeof o.followed === "boolean"
      ? o.followed
      : typeof o.followed === "string"
        ? /^(true|yes|1)$/i.test(o.followed.trim())
          ? true
          : /^(false|no|0)$/i.test(o.followed.trim())
            ? false
            : undefined
        : undefined;
  const why = typeof o.why === "string" && o.why.trim() ? o.why.trim().slice(0, 240) : undefined;
  // Lab (library records): the template slide the row does the job of; checked against the library after the plan.
  const tpl =
    typeof o.tpl === "string" && /^(t\d{1,3}|none)$/i.test(o.tpl.trim())
      ? o.tpl.trim().toLowerCase()
      : undefined;
  return {
    skeleton: skeleton as PlannedSlide["skeleton"],
    blocks: chosen.slice(0, skeleton === "two" ? 2 : 1),
    headline: named,
    ...(typeof o.focus === "string" && o.focus ? { focus: o.focus } : {}),
    ...(typeof o.exhibit === "string" && o.exhibit ? { exhibit: o.exhibit } : {}),
    from,
    // A kind of point the list does not hold is dropped, never a failure.
    ...(messageKind ? { message: messageKind } : {}),
    ...(followed !== undefined ? { followed } : {}),
    ...(why ? { why } : {}),
    ...(tpl ? { tpl } : {}),
  };
}

/* ── The work on one slide ─────────────────────────────────────────── */

type Work = {
  section: string;
  summary: boolean;
  /** The outline row the slide is: its sources are the only material the slide may draw on. */
  row: OutlineRow;
  planned: PlannedSlide;
  asked: Msg[];
  reply: string;
  raw: unknown;
  result: SlideResult | null;
  /** Failures from outside the slide (the whole-set check, the visual review). */
  extra: string[];
  changed: boolean;
  /** The chart of a cited table of the report part, built by code with a fact for every value (table-chart.ts). */
  tableChart?: { block: Record<string, unknown>; facts: DeclaredFact[] };
  /** A slide that was salvaged (salvage.ts) stays in the set whatever the whole-set check says. */
  forced?: boolean;
};

const failuresOf = (w: Work) => [...(w.result?.failures ?? ["no slide came back"]), ...w.extra];

const CHART_BLOCKS = new Set(["column", "bar_ranked", "line", "donut", "stacked"]);

/**
 * The slide's chart is the cited table's own chart, when the part holds one (values are the table's, a fact each) and
 * it passes the slide's own block checks where it would sit (checks.ts checkDesign: its words, data and shape in this
 * slide's skeleton). A code chart that fails them steps aside: the model's own block stays, and its failures go to the
 * fix round as failures of a block the model wrote.
 */
function useTableChart(w: Work, facts: Facts) {
  const t = w.tableChart;
  if (!t || !w.raw || typeof w.raw !== "object" || Array.isArray(w.raw)) return;
  const own = w.raw as { blocks?: unknown[]; facts?: unknown[] };
  const at = (own.blocks ?? []).findIndex(
    (b) => b && typeof b === "object" && CHART_BLOCKS.has(String((b as { type?: unknown }).type))
  );
  if (at < 0) return;
  const have = new Set(t.facts.map((f) => f.ref));
  const slide = {
    ...own,
    blocks: own.blocks!.map((b, i) => (i === at ? t.block : b)),
    facts: [
      ...(Array.isArray(own.facts) ? own.facts : []).filter(
        (f) => !(f && typeof f === "object" && have.has(String((f as { ref?: unknown }).ref)))
      ),
      ...t.facts,
    ],
  };
  const design = checkDesign(slide, facts, { section: w.section, page: null, summary: w.summary });
  if ("frameError" in design || !design.check?.slide) return;
  if (design.check.failures.some((f) => f.block === at)) return;
  w.raw = slide;
}

/**
 * A figure typed into a slide's words that the slide's facts state: its fact's ref goes in (repair.ts), and the slide is
 * checked again; kept only when that leaves fewer typed figures standing. What no fact states stays a failure, so the
 * check decides on the result exactly as before. One pass for the build's `checkWork` and for a change's or an add's
 * fill (edit.ts). Null: nothing typed, nothing a fact states, or no better for it.
 */
export function settleTypedFigures(
  raw: unknown,
  facts: Facts,
  result: SlideResult,
  place: SlidePlace
): { raw: unknown; result: SlideResult } | null {
  const count = (r: SlideResult) => r.failures.filter((f) => causeOf(f) === "typed_figure").length;
  if (result.ok || !count(result)) return null;
  const typed = substituteTypedFigures(raw, facts);
  if (!typed) return null;
  const again = checkSlide(typed.slide, facts, place);
  return count(again) < count(result) ? { raw: typed.slide, result: again } : null;
}

function checkWork(w: Work, facts: Facts) {
  useTableChart(w, facts);
  // Ratio and comparison words are checked against the figures; what they don't bear out is made plain.
  // Internal ids never reach a slide: an item id is taken out, a bare ref becomes its figure.
  const stripped = stripInternalRefs(w.raw);
  if (stripped.did) w.raw = stripped.slide;
  const ratio = fixRatioWords(w.raw, facts);
  if (ratio.did.length) w.raw = ratio.slide;
  if (slideStub(w.raw)) {
    // A block with no data (a KPI block with no tiles) may still be mended in code from the slide's own words.
    const place = { section: w.section, page: null, summary: w.summary };
    const mended = mendSlide(w.raw, facts, place);
    const again =
      mended && !slideStub(mended.slide) ? checkSlide(mended.slide, facts, place) : null;
    if (mended && again?.ok) {
      w.raw = mended.slide;
      w.result = again;
      return;
    }
    w.result = { ok: false, failures: [`The reply is no slide: ${slideStub(w.raw)}`], check: null };
    return;
  }
  w.result = checkSlide(w.raw, facts, { section: w.section, page: null, summary: w.summary });
  // A headline that overflows its two lines is shortened (the result names the slide), never cured by the slide's body
  // going to its fallback (review of #1076).
  if (
    !w.result.ok &&
    w.result.check?.failures.some((f) => f.check === "V6" && /^Headline\b/.test(f.reason))
  ) {
    const fitted = fitHeadline(w.planned.headline, facts);
    if (fitted !== w.planned.headline) {
      w.planned = { ...w.planned, headline: fitted };
      w.raw = withHeadline(w.raw, fitted);
      w.result = checkSlide(w.raw, facts, { section: w.section, page: null, summary: w.summary });
    }
  }
  // What code can mend without a call: the so-what left out, a panel drawn full width.
  if (!w.result.ok && w.result.check) {
    const healed = healSlide(w.raw, w.result.check.failures);
    if (healed && w.result.failures.length === w.result.check.failures.length) {
      const again = checkSlide(healed.slide, facts, {
        section: w.section,
        page: null,
        summary: w.summary,
      });
      if (again.ok) {
        w.raw = healed.slide;
        w.result = again;
      }
    }
  }
  // A figure typed into the slide's words that a fact states (the fact's own ref goes in, with both sources for a range).
  const typed = settleTypedFigures(w.raw, facts, w.result, {
    section: w.section,
    page: null,
    summary: w.summary,
  });
  if (typed) {
    w.raw = typed.raw;
    w.result = typed.result;
  }
  // Form problems (a long headline or title, a one-tile KPI block, too many items) are fixed in code, not dropped.
  if (!w.result.ok) {
    const place = { section: w.section, page: null, summary: w.summary };
    const mended = mendSlide(w.raw, facts, place);
    if (mended) {
      w.raw = mended.slide;
      w.result = checkSlide(w.raw, facts, place);
    }
  }
}

/** The figures the body slides show, "S1:n4 = 17 million (Global sales)", for the summary's fill. */
function shownFigures(works: readonly Work[], facts: Facts): string[] {
  const out = new Map<string, string>();
  for (const w of works) {
    if (w.summary || !w.result?.ok) continue;
    for (const p of labelled(w.raw))
      if (!out.has(p.ref) && facts.book.get(p.ref))
        out.set(p.ref, `${p.ref} = ${facts.book.get(p.ref)!.written} (${p.label})`);
    for (const ref of refsIn(w.raw))
      if (!out.has(ref) && facts.book.get(ref))
        out.set(ref, `${ref} = ${facts.book.get(ref)!.written}`);
  }
  return [...out.values()];
}

/**
 * The summary shows only what the slides after it prove (its own rule): a tile whose figure no body slide shows takes
 * a body slide's figure and label instead; a finding that names one goes when four others remain.
 */
function mendSummary(raw: unknown, works: readonly Work[]): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const s = JSON.parse(JSON.stringify(raw)) as {
    blocks?: {
      type?: string;
      tiles?: { value?: { ref?: string; calc?: string; of?: string[] }; label?: string }[];
    }[];
    findings?: { text?: string; lead?: string }[];
  };
  const body = works.filter((w) => !w.summary && !failuresOf(w).length);
  const shown = new Set(body.flatMap((w) => refsIn(w.raw)));
  const pairs = body.flatMap((w) => labelled(w.raw)).filter((p) => shown.has(p.ref));
  const tiles = s.blocks?.[0]?.tiles;
  if (tiles) {
    const refsOf = (t: (typeof tiles)[number]) =>
      t.value?.ref ? [t.value.ref] : (t.value?.of ?? []);
    // The figures the tiles keep are taken first, so a swap never repeats one.
    const used = new Set<string>(
      tiles.flatMap((t) => (refsOf(t).every((r) => shown.has(r)) ? refsOf(t) : []))
    );
    s.blocks![0]!.tiles = tiles
      .map((t) => {
        const refs = t.value?.ref ? [t.value.ref] : (t.value?.of ?? []);
        if (refs.length && refs.every((r) => shown.has(r))) {
          refs.forEach((r) => used.add(r));
          return t;
        }
        const swap = pairs.find((p) => !used.has(p.ref));
        if (!swap) return null;
        used.add(swap.ref);
        return { value: { ref: swap.ref }, label: swap.label };
      })
      .filter((t): t is NonNullable<typeof t> => !!t);
  }
  if (s.findings && s.findings.length > 4) {
    const keep = s.findings.filter((f) => refsIn(f).every((r) => shown.has(r)));
    if (keep.length >= 4) s.findings = keep.slice(0, 5);
  }
  return s;
}

function setConsistency(works: Work[], facts: Facts) {
  const fails = consistencyFailures(
    works.map((w, index) => ({ index, raw: w.raw, summary: w.summary })),
    facts
  );
  works.forEach((w, i) => {
    w.extra = w.extra.filter((x) => x.startsWith("Visual:"));
    w.extra.push(...(fails.get(i) ?? []));
  });
}

/* ── Planning ──────────────────────────────────────────────────────── */

/** A model call that is tried again once when it fails or comes back with nothing usable (never when stopped). */
async function twice<T>(
  signal: AbortSignal,
  call: () => Promise<T | null>
): Promise<{ value: T | null; retried: boolean }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const value = await call();
      if (value !== null) return { value, retried: attempt > 0 };
    } catch (e) {
      if (signal.aborted) throw e;
    }
  }
  return { value: null, retried: true };
}

const wordsOf = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const sameWords = (a: string, b: string) =>
  wordsOf(a).join(" ").toLowerCase() === wordsOf(b).join(" ").toLowerCase();

/**
 * A row's headline: its title as the analyst agreed it, built as written whenever it fits the slide wrapped (two lines:
 * repair.ts headlineFits; tester trace 10 Nov, claim 2). The planner's line is taken when it is that title with its
 * figures written as refs. Only a title too long to fit even wrapped is shortened: to its own words up to a clause
 * boundary (the claim unchanged, mend.ts shorter), else to the planner's tightening, else to its first words that fit.
 * A shortened title is named on the card before Make (row-material.ts) and in the result (titleNote).
 */
export function headlineFor(title: string, planned: string | undefined, facts: Facts): string {
  const said = planned?.trim() ?? "";
  const written = (t: string) =>
    t.replace(/\{([^{}]+)\}/g, (m, ref: string) => facts.figures.get(ref.trim())?.written ?? m);
  if (said && sameWords(written(said), written(title))) return fitHeadline(said, facts);
  return fitHeadline(title, facts, said);
}

/**
 * A headline as it can be built: as given when it fits the slide (repair.ts headlineFits, the layout's own measure in
 * the deck's font); else its own words up to a clause boundary, else the planner's tightening, else its first words
 * that fit. Run on the title, again once its figures are settled, and when the slide's check finds it overflowing
 * (review of #1076), so a headline is never what sends a slide to its fallback.
 */
export function fitHeadline(text: string, facts: Facts, planned = ""): string {
  const fits = (t: string) => headlineFits(t, facts);
  if (fits(text)) return text.trim();
  const clause = shorter(text, "sentence").find(fits);
  if (clause) return clause;
  if (planned && fits(planned)) return planned;
  const words = wordsOf(text);
  let n = Math.min(words.length, headlineWords());
  while (n > 3 && !fits(words.slice(0, n).join(" "))) n--;
  return words.slice(0, n).join(" ");
}

/** A line's numbers by value (a year-shaped whole number is a date, not a figure), as the reader reads them. */
const valuesIn = (t: string) =>
  readFigures(t, { every: true })
    .filter(
      (r) =>
        !(
          r.unit === null &&
          r.scale === 1 &&
          Number.isInteger(r.value) &&
          r.value >= 1900 &&
          r.value <= 2100
        )
    )
    .map((r) => ({ raw: r.raw, value: Math.abs(r.value) }));

/**
 * One short line for each slide whose headline is not the title the analyst signed off on the card (sprint B, item 3:
 * nothing changes a signed-off title silently). Only titles they edited: a change to a title Moe wrote is our own
 * checking and stays silent (CEO, 22 Oct; causes.ts removedNote). The reason is read from the two lines themselves, so
 * every step that changes a headline (the settle, the salvage's clause cut, a fit) is named rightly: a figure of the
 * title that the slide no longer shows (by value, so "$98" printed as "USD 98" is kept); else a title shortened; else
 * a title replaced. Null when every edited title was built as written.
 *
 * `swapped` (28 Nov, live walk C5: the analyst's 23% was drawn as the sources' 22% and nothing said so): the line for a
 * title whose figures were swapped for others its sources state, every other word kept ({{page}}, {{said}}, {{used}}).
 * Given, a swap is named as one; absent (the .pptx path), it is said as before. Pure: `{page, signed, built}` for any
 * title the analyst signed off, compared by code; it only says, never puts their words back.
 */
/** A title's figure tokens printed as their figures are written. */
const printedTitle = (t: string, facts: Facts) =>
  t.replace(/\{([^{}]+)\}/g, (m, ref: string) => facts.figures.get(ref.trim())?.written ?? m);

/**
 * A title's words around its figures, as titleNote compares them: each figure as the reader reads it ("USD 98", its unit
 * and scale) taken out first, tokens printed.
 */
export function titleWords(t: string, facts: Facts): string[] {
  let rest = printedTitle(t, facts);
  for (const r of readFigures(rest, { every: true })) rest = rest.replace(r.raw, " ");
  return lineWords(rest, facts).filter((w) => !/\d/.test(w));
}

export function titleNote(
  slides: readonly { page: number; signed: string; built: string }[],
  facts: Facts,
  swapped?: string
): string | null {
  const out: string[] = [];
  const printed = (t: string) => printedTitle(t, facts);
  const words = (t: string) => titleWords(t, facts);
  for (const s of slides) {
    const shown = valuesIn(printed(s.built));
    const lost = valuesIn(s.signed).filter(
      (f) =>
        !shown.some((v) => v.value === f.value || Math.abs(v.value - f.value) <= f.value * 1e-6)
    );
    const signed = words(s.signed);
    const built = words(s.built);
    const own = new Set(signed);
    const same = signed.join(" ") === built.join(" ");
    if (same && !lost.length) continue;
    const quoted = [...new Set(lost.map((f) => `"${f.raw}"`))];
    const list =
      quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}` : quoted[0];
    const added = built.filter((w) => !own.has(w)).length;
    const kept = added === 0;
    // The same words with other figures in place of theirs: each of theirs the slide lost, the one it shows instead.
    const signedValues = valuesIn(s.signed);
    const gained = shown.filter(
      (v) =>
        !signedValues.some(
          (f) => v.value === f.value || Math.abs(v.value - f.value) <= f.value * 1e-6
        )
    );
    if (swapped && same && lost.length && gained.length === lost.length) {
      const and = (xs: readonly string[]) =>
        xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0]!;
      out.push(
        fillIn(swapped, {
          page: String(s.page),
          said: and([...new Set(lost.map((f) => f.raw))]),
          used: and([...new Set(gained.map((f) => f.raw))]),
        })
      );
      continue;
    }
    // A figure taken out may take a word or two with it, and bring one for the sentence to read ("an" → "a").
    if (list && added <= 2 * quoted.length)
      out.push(
        `Slide ${s.page}'s title leaves out ${list}: its part of the sources doesn't give ${quoted.length > 1 ? "them" : "it"}.`
      );
    else if (kept)
      out.push(`Slide ${s.page}'s title was too long for the slide, so I shortened it.`);
    else
      out.push(
        `Slide ${s.page}'s title couldn't be kept as written, so it shows a line from its part.`
      );
  }
  return out.length ? out.join(" ") : null;
}

/** A row's own facts: the items of the sources it names, and no others. */
const rowItems = (facts: Facts, row: OutlineRow) =>
  facts.items.filter((i) => row.sources.includes(i.sourceId));

/** What a row's slide draws on when its plan named nothing of its own: its figure-bearing items first, up to four. */
function rowFrom(facts: Facts, row: OutlineRow, digest: readonly FactItem[]): string[] {
  const own = digest.filter((i) => row.sources.includes(i.sourceId));
  const pool = own.length ? own : rowItems(facts, row);
  return [...pool.filter((i) => i.refs.length), ...pool.filter((i) => !i.refs.length)]
    .slice(0, 4)
    .map((i) => i.id);
}

/** The planned slide for a row, from the planner's entry when there is one: the row's headline, its own sources only. */
function rowSlide(
  facts: Facts,
  row: OutlineRow,
  index: number,
  entry: PlannedSlide | null,
  digest: readonly FactItem[]
): PlannedSlide {
  const own = new Set(rowItems(facts, row).map((i) => i.id));
  const from = (entry?.from ?? []).filter((id) => own.has(id));
  const base: PlannedSlide = entry ?? {
    skeleton: "full",
    blocks: ["points"],
    headline: "",
    from: [],
  };
  // Only the first slide can be the executive summary (it is filled last, from what the others show).
  const moved =
    base.skeleton === "summary" && index > 0
      ? { skeleton: "panel" as const, blocks: ["kpi_tiles" as BlockType] }
      : {};
  const merged: PlannedSlide = {
    ...base,
    ...moved,
    // The row's own message is Moe's intent, shown on the card: it stands over the planner's.
    ...(row.message ? { message: row.message } : {}),
    headline: headlineFor(cleanWords(row.title), entry?.headline, facts),
    from: from.length ? from : rowFrom(facts, row, digest),
  };
  const labSkeleton =
    row.labSkeleton && SKELETONS.has(row.labSkeleton) ? row.labSkeleton : undefined;
  const labBlocks = (row.labBlocks ?? []).filter((b) =>
    (BLOCK_TYPES as readonly string[]).includes(b)
  ) as BlockType[];
  // Infer followed when the planner omitted it but the row named a template default.
  const hasDefault = !!(labSkeleton || labBlocks.length);
  const matchedDefault =
    hasDefault &&
    (!labSkeleton || labSkeleton === merged.skeleton) &&
    (!labBlocks.length ||
      labBlocks.some((b) => merged.blocks.includes(b)) ||
      (merged.blocks[0] != null && labBlocks.includes(merged.blocks[0]!)));
  const withFollowed: PlannedSlide = {
    ...merged,
    ...(merged.followed === undefined && hasDefault ? { followed: matchedDefault } : {}),
  };
  // Lab third arm only: force template layout after merge (default path never overrides).
  if (!row.labForceLayout || (!labSkeleton && !labBlocks.length)) return withFollowed;
  const skeleton = labSkeleton ?? withFollowed.skeleton;
  const blocks = labBlocks.length
    ? labBlocks.slice(0, skeleton === "two" ? 2 : 1)
    : withFollowed.blocks.slice(0, skeleton === "two" ? 2 : 1);
  return { ...withFollowed, skeleton, blocks, followed: true };
}

/**
 * The headline a row's slide can carry: its title with every typed figure a fact of the row's own material (`own`)
 * states as that fact's ref; a figure no fact states (or a ref no source holds) goes by one rewrite call that keeps every
 * other word (held to it: repair.ts rewriteKeeps), else by its clause (the filing's
 * clause cutter); a headline neither can keep readable is null (the caller takes the row material's closest whole short
 * sentence, one no other slide has). Worked-out figures are left to the slide's checks.
 */
async function settleHeadline(
  planned: PlannedSlide,
  facts: Facts,
  own: ReadonlySet<string>,
  ask: (msgs: Msg[]) => Promise<unknown>
): Promise<{ headline: string | null; removed: string[] }> {
  let headline = planned.headline;
  // Only the row's own material states a figure its title types (c-dd01/3 bound another row's "85–90%"); one that
  // several of its facts state is stated, as the card read it (repair.ts titleProblems).
  const typed = substituteTypedFigures({ headline, from: planned.from }, facts, own, "first");
  if (typed) headline = (typed.slide as { headline: string }).headline;
  const failing = failingFigures(headline, facts, false);
  if (!failing.length) return { headline, removed: [] };
  const removed = failing.map((f) => f.written);
  const why = `Headline types a figure no fact states: ${failing.map((f) => f.written).join(", ")}`;
  const line = rewrittenLine(
    await ask(rewriteMessages({ headline, from: planned.from }, "headline", [why], facts, own)),
    "headline"
  );
  // A figure the rewrite typed again that the title had as a ref becomes that ref; anything else it adds is refused.
  const again = line
    ? substituteTypedFigures({ headline: line, from: planned.from }, facts, own, "first")
    : null;
  const said = again ? (again.slide as { headline: string }).headline : line;
  if (said && rewriteKeeps(headline, said, facts)) return { headline: said, removed };
  return { headline: headlineWithout(headline, facts), removed };
}

type Planned = {
  slides: PlannedSlide[];
  /** Runs of rows whose call was tried twice, or planned by code after it failed twice (for the record). */
  handled: { rows: string; how: "retried" | "from_row" }[];
};

/**
 * The outline planned: one slide per row, in order. Rows go to the planner in runs of at most `max_slides_per_call`, all
 * at once; each run sees its rows' own facts, narrowed to the row's title. A run whose call fails twice is planned by
 * code (points from the row's own material, which the fill then writes in Moe's words), so no row is ever lost.
 */
async function planOutline(
  facts: Facts,
  kit: DesignKit,
  tally: Tally,
  o: {
    rows: readonly OutlineRow[];
    reader: string | null;
    signal: AbortSignal;
    /** Lab template-reader only: the template's library lines (lab-structure.ts labLibraryPrompt). */
    library?: { block: string; rule: string; shapeExtra: string };
  }
): Promise<Planned> {
  const digestMax = digestChars();
  const perCall = maxSlidesPerCall();
  const tokens = { section: sectionTokens() };
  const runs = Math.ceil(o.rows.length / perCall);
  const size = Math.ceil(o.rows.length / runs);
  const starts = Array.from({ length: runs }, (_, k) => k * size);
  const slides: PlannedSlide[] = new Array<PlannedSlide>(o.rows.length);
  const handled: Planned["handled"] = [];
  if (runs > 1) tally.note(`${runs} planning calls in parallel`);
  await pool(starts, slidesParallel(), async (start) => {
    const rows = o.rows.slice(start, start + size);
    const each = Math.floor(digestMax / rows.length);
    const picked = new Set(
      rows.flatMap((r) =>
        factsDigest({ ...facts, items: rowItems(facts, r) }, each, r.title).map((i) => i.id)
      )
    );
    const digest = facts.items.filter((i) => picked.has(i.id));
    const planned = await twice(o.signal, async () => {
      const r = await tally.ask(
        outlineMessages(facts, digest, kit, {
          reader: o.reader,
          rows: o.rows,
          first: start + 1,
          last: start + rows.length,
          ...(o.library ? { library: o.library } : {}),
        }),
        tokens.section
      );
      const plan = ((r.data as { plan?: unknown })?.plan as unknown[] | undefined) ?? [];
      const read = plan.slice(0, rows.length).map((p) => plannedSlide(p, facts));
      return read.some(Boolean) ? read : null;
    });
    const label = `${start + 1}-${start + rows.length}`;
    if (!planned.value) handled.push({ rows: label, how: "from_row" });
    else if (planned.retried) handled.push({ rows: label, how: "retried" });
    rows.forEach((row, k) => {
      slides[start + k] = rowSlide(facts, row, start + k, planned.value?.[k] ?? null, digest);
    });
  });
  return { slides, handled };
}

/** The page of the first slide: 2 after the cover; 1 when the analyst asked for one slide (no cover). */
export const firstPage = (plan: Pick<SlidePlan, "cover">) => (plan.cover === false ? 1 : 2);

/** Calls the preview's listener; a listener that fails never stops the file. */
export function preview(deps: MakerDeps, pages: PreviewPage[]) {
  try {
    deps.onPreview?.(pages);
  } catch {
    // The card says the preview couldn't be shown; the PowerPoint is still made.
  }
}

/** Stop landed: do not build the PowerPoint and do not send it to the visual render. */
export function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("stopped");
}

/* ── Drawing the plan ──────────────────────────────────────────────── */

function figureNotes(raw: unknown, facts: Facts): string {
  const lines: string[] = [];
  for (const ref of refsIn(raw)) {
    const f = facts.figures.get(ref);
    if (!f) continue;
    const src = facts.sources.find((s) => s.id === f.sourceId);
    lines.push(
      `${f.written}: "${f.sentence}" (${src?.title ?? f.sourceId}${src?.url ? `, ${src.url}` : ""})`
    );
  }
  return lines.length ? `Where each figure comes from:\n${lines.join("\n")}` : "";
}

/** The cover's kicker: the reader the analyst named, else the kind of file. */
export const coverKicker = defineTable("copy:slides.COVER_KICKER", {
  reader: "For {{reader}}",
  none: "Slides",
});

/** The cover's subtitle: the deck's one sentence when the analyst agreed one (S6), else the question, else null. The one
 *  rule: `pagesOf` draws it and the bench's titles judge (evals/bench/file-evidence.ts titlesOf) reads it. */
export function coverSubtitleOf(plan: Pick<SlidePlan, "thesis" | "question">): string | null {
  return plan.thesis?.trim() || plan.question?.trim() || null;
}

/** Every page of the plan, laid out: the cover, then each slide. Deterministic, so the preview and the file agree
 *  and an edit to one slide leaves the others as they were. */
export function pagesOf(plan: SlidePlan, given: Facts): (PreviewPage & { notes?: string })[] {
  // The plan's look is the deck's: every page is drawn in it, whatever look the facts were read for.
  const deckLook = lookOf(plan.look);
  // Lab template-reader: the plan's template palette is the deck's too (absent on every normal deck: as before).
  const facts: Facts =
    given.look === deckLook && given.labPalette === plan.labPalette
      ? given
      : {
          ...given,
          look: deckLook,
          ...(plan.labPalette ? { labPalette: plan.labPalette } : {}),
        };
  const kicker = coverKicker();
  const cover = layoutCover(
    {
      title: plan.title,
      subtitle: coverSubtitleOf(plan) ?? "",
      kind: plan.reader
        ? fillIn(kicker.reader, { reader: readerPhrase(plan.reader) })
        : kicker.none,
      date: plan.date,
    },
    paletteOf(deckLook, plan.labPalette)
  );
  const pages: (PreviewPage & { notes?: string })[] =
    plan.cover === false ? [] : [{ page: 1, layout: cover }];
  plan.slides.forEach((s, i) => {
    const page = i + firstPage(plan);
    const r = checkSlide(s.slide, facts, {
      section: s.section,
      page,
      summary: s.summary,
      // A lab frame writes the page number with the count ("02 / 11"); classic's footer never reads it.
      ...(facts.labPalette?.frame ? { pages: plan.slides.length + firstPage(plan) - 1 } : {}),
    });
    const layout: SlideLayout | null = r.check?.layout ?? null;
    if (!layout) return;
    pages.push({ page, layout, notes: figureNotes(s.slide, facts) });
  });
  return pages;
}

export async function buildFile(plan: SlidePlan, facts: Facts) {
  const pages = pagesOf(plan, facts);
  const pptx = await buildPptx(
    pages.map((p): PptxPage => ({ layout: p.layout, ...(p.notes ? { notes: p.notes } : {}) })),
    { title: plan.title }
  );
  return { pages: pages.map(({ page, layout }) => ({ page, layout })), pptx };
}

/* ── Looking at the drawn pages ────────────────────────────────────── */

/** What one look saw: the findings by page (low-severity flags dropped), and the pages whose review call failed. */
export type Looked = { flags: DesignFinding[]; unchecked: number[] };

/**
 * Renders `pages` of the plan in batches and reviews each batch, all in parallel. Findings come back by page. A drawing
 * that fails throws (the caller marks the deck not looked over); a review call that fails only leaves its pages
 * unchecked (a failed design check never fails the deck).
 */
export async function look(
  plan: SlidePlan,
  facts: Facts,
  pageNumbers: readonly number[],
  deps: MakerDeps,
  tally: Tally
): Promise<Looked> {
  throwIfStopped(deps.signal);
  if (!deps.render || !deps.review || !pageNumbers.length) return { flags: [], unchecked: [] };
  const all = pagesOf(plan, facts);
  const wanted = all.filter((p) => pageNumbers.includes(p.page));
  const batches: (typeof wanted)[] = [];
  const batch = renderBatch();
  for (let i = 0; i < wanted.length; i += batch) batches.push(wanted.slice(i, i + batch));
  const flags = await Promise.all(
    batches.map(async (b) => {
      // A Stop during drawing must not render the deck and then hand it over.
      throwIfStopped(deps.signal);
      const pptx = await buildPptx(
        b.map((p) => ({ layout: p.layout })),
        { title: plan.title }
      );
      throwIfStopped(deps.signal);
      const images = await deps.render!(pptx);
      const named = images.map((im) => ({ n: b[im.n - 1]?.page ?? im.n, png: im.png }));
      const out = await deps.review!(named, (usd) => tally.countUsd(usd)).catch((err) => {
        if (deps.signal.aborted) throw err;
        return { flags: [], failed: named.map((x) => x.n) };
      });
      return {
        flags: out.flags
          .filter((f) => f.slide > 0 && (f.severity === "high" || f.severity === "medium"))
          .map(
            (f): DesignFinding => ({
              page: f.slide,
              text: f.message,
              ...(f.fix ? { fix: f.fix } : {}),
              severity: f.severity as DesignFinding["severity"],
            })
          ),
        unchecked: out.failed ?? [],
      };
    })
  );
  return { flags: flags.flatMap((f) => f.flags), unchecked: flags.flatMap((f) => f.unchecked) };
}

/**
 * The pages could not be drawn for the look (the Document Server is down, B-3): the slides go out unreviewed, and the
 * card says they weren't looked over (pptx.ts outcomeLine). The caller records the design check as not run.
 */
export function notLookedAt(plan: SlidePlan): null {
  plan.unreviewed = true;
  return null;
}

/** A finding as the fix round reads it: what is wrong, and the check's suggested fix when it gave one. */
export const visualFailure = (f: DesignFinding): string =>
  `Visual: ${f.text}${f.fix ? ` Suggested fix: ${f.fix}` : ""}`;

/* ── The whole job ─────────────────────────────────────────────────── */

export type MakeOptions = {
  /** Who reads it, in the analyst's words. */
  reader?: string | null;
  /**
   * The deck's title (the offer's title field, maybe edited): the cover, and every slide's eyebrow and footer. Absent:
   * the facts' own title (the simpledoc's name).
   */
  title?: string | null;
  /** The look the deck is drawn in (theme.ts lookOf; an id nothing knows is classic). Absent: classic. */
  look?: string | null;
  /** The deck's one sentence as the card left it (S6): the cover's subtitle. Absent: the question, as before. */
  thesis?: string | null;
  /**
   * The outline the analyst agreed (decks S2), one row per slide after the cover, in order: each row's title is its
   * slide's headline, and `sources` are the facts' source ids it draws on (`A2` an answer, `R1` a simpledoc part,
   * document-agents/deck-material.ts). The deck is the cover and one slide per row, always (decks S3).
   */
  outline: OutlineRow[];
  /** "13 October 2026" (tests fix it). */
  date?: string;
  /**
   * Lab template-reader only: genre skill draft appended onto Classic reading-standard for this one Make.
   * Absent: Classic kit only.
   */
  skillMarkdown?: string | null;
  /** Lab third arm: force each row's labSkeleton/labBlocks after plan. */
  labForceLayout?: boolean;
  /**
   * Lab template-reader only: the template's palette and font (template-look.ts labPaletteOf), drawn on every page and
   * kept on the plan. Absent: the look's theme, as every normal deck.
   */
  labPalette?: DesignPalette;
  /** Lab: one template record for verify (and row defaults already applied upstream). */
  labTemplate?: {
    name: string;
    slides: {
      i: number;
      title: string;
      skeleton?: PlannedSlide["skeleton"];
      blocks?: BlockType[];
      message?: string;
      needs?: string;
      /** The template slide's number (library records): the planner picks `t<n>`. */
      n?: number;
      /** The template slide's own section label (a framed deck's eyebrow). */
      eyebrow?: string;
    }[];
  };
};

export const dateWords = (d: Date) =>
  d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export async function makeSlides(
  input: FactsInput,
  opts: MakeOptions,
  deps: MakerDeps
): Promise<MakeResult> {
  const tally = new Tally(deps);
  const t0 = tally.now();
  const inFlight = slidesParallel();
  const fillMax = fillTokens();
  const roundsMax = maxRounds();
  deps.onStep?.(0);
  tally.start("read facts");
  const title = opts.title?.trim();
  const deckLook = lookOf(opts.look);
  const facts = readFacts(title ? { ...input, title } : input, deckLook, opts.labPalette);
  const kitRaw = await designKit();
  const skillOverlay = opts.skillMarkdown?.trim();
  // Clone the kit when overlaying: designKit() may be shared/derived; never mutate base.body in place.
  const kit = skillOverlay
    ? {
        ...kitRaw,
        base: {
          ...kitRaw.base,
          body: `${kitRaw.base.body}\n\n# Template skill (this deck only)\n\n${skillOverlay}`,
        },
      }
    : kitRaw;
  const reader = opts.reader?.trim() || null;
  // The deck is its outline: the cover, then one slide per row, in order (the count is literally the rows plus one).
  const forceLayout = !!opts.labForceLayout;
  const rows = opts.outline
    .map((r) => ({
      title: r.title.trim(),
      sources: [...new Set(r.sources)],
      ...(r.message ? { message: r.message } : {}),
      ...(r.signed ? { signed: true as const } : {}),
      ...(r.labSkeleton ? { labSkeleton: r.labSkeleton } : {}),
      ...(r.labBlocks?.length ? { labBlocks: r.labBlocks } : {}),
      ...(r.labNeeds?.trim() ? { labNeeds: r.labNeeds.trim() } : {}),
      ...(forceLayout || r.labForceLayout ? { labForceLayout: true as const } : {}),
    }))
    .filter((r) => r.title);
  if (!rows.length) throw new Error("A deck is made from its outline, and the outline has no rows");
  const total = rows.length + 1;
  const cover = true;
  const first = 2;
  const cap = timeCapMs(total);
  tally.deadline = t0 + hardTimeMs(total);
  tally.note(`${facts.items.length} passages, ${facts.figures.size} figures`);

  deps.onStep?.(1);
  tally.start("plan");
  // Lab (library records): the planner picks each row's template slide by meaning; code checks the picks.
  const library = libraryOf(opts.labTemplate);
  const planned = await planOutline(facts, kit, tally, {
    rows,
    reader,
    signal: deps.signal,
    ...(library.length ? { library: labLibraryPrompt(library) } : {}),
  });
  if (library.length) planned.slides = checkPicks(planned.slides, library, forceLayout);
  for (const h of planned.handled) tally.note(`rows ${h.rows}: ${h.how}`);
  try {
    deps.onPlanned?.({ slides: planned.slides });
  } catch {
    // Lab grade record must never stop the file.
  }

  deps.onStep?.(2);
  tally.start("fill");
  // No sections: every slide's eyebrow is the deck's title (checks.ts layoutContext). A lab deck drawn in its
  // template's frame: each slide's eyebrow is its picked template slide's section label (template-frame.ts).
  const framed = frameSections(planned.slides, library, opts.labPalette?.frame);
  const works: Work[] = planned.slides.map(
    (p, i): Work => ({
      section: framed[i] ?? "",
      summary: i === 0 && p.skeleton === "summary",
      row: rows[i]!,
      planned: p,
      asked: [],
      reply: "",
      raw: null,
      result: null,
      extra: [],
      changed: true,
    })
  );
  // Figures an outline title typed that no source states: never on a slide, named in the chat's handover (untraced).
  const titleFigures: Untraced[] = [];
  // A row's title that types a figure is settled before any slide is written, so no fill or fix fights its headline:
  // a figure a fact of the row's own material states becomes that fact's ref; one no fact states gets the one targeted
  // rewrite that takes it out (every other word kept), then the filing's clause cutter; a title neither can keep
  // readable takes its material's first short sentence.
  const settled = await pool(works, inFlight, (w) =>
    settleHeadline(
      w.planned,
      facts,
      new Set(rowItems(facts, w.row).map((i) => i.id)),
      async (msgs) => {
        try {
          return (await tally.ask(msgs, 400)).data;
        } catch (e) {
          if (deps.signal.aborted) throw e;
          return null;
        }
      }
    )
  );
  // In order, so no two slides take the same sentence of their material as their headline.
  const taken = new Set<string>();
  works.forEach((w, i) => {
    const s = settled[i]!;
    // Fitted again once its figures are settled (a ref prints its figure) or the fallback gave it a sentence.
    const headline = fitHeadline(
      s.headline ??
        (fallbackSlide(w.planned, rowItems(facts, w.row), facts, taken).headline as string),
      facts
    );
    taken.add(headline.toLowerCase());
    if (headline !== w.planned.headline) {
      tally.note(`row ${i + 1}: headline figure settled`);
      w.planned = { ...w.planned, headline };
    }
    for (const figure of s.removed) titleFigures.push({ figure, page: i + first });
  });
  // A slide drawn from a sourced table (its own citations, or a file that names itself) uses that table's chart, built
  // by code: the slide's source line names who stands behind every value (checks.ts sourceFor).
  for (const w of works) {
    if (w.summary || !w.planned.blocks.some((b) => CHART_BLOCKS.has(b))) continue;
    for (const id of w.planned.from.filter((x) => /\.t\d+$/.test(x))) {
      const made = sourcedTable(facts, id) ? chartFromTable(facts, id) : null;
      if (made?.ok) {
        w.tableChart = { block: made.block, facts: made.facts };
        break;
      }
    }
  }
  const headlines = works.map((w, i) => `${i + 1}. ${w.planned.headline}`);
  let done = 0;
  const fill = async (w: Work, shown?: string[]) => {
    const i = works.indexOf(w);
    w.asked = fillMessages(facts, kit, {
      reader,
      slide: w.planned,
      index: i,
      total: works.length,
      others: headlines.filter((_, j) => j !== i),
      items: facts.items.filter((it) => w.planned.from.includes(it.id)),
      ...(shown ? { shown } : {}),
    });
    try {
      const r = await tally.ask(w.asked, fillMax);
      w.reply = r.text;
      w.raw = withHeadline(tidy(r.data), w.planned.headline);
    } catch (e) {
      if (deps.signal.aborted) throw e;
      w.raw = null;
    }
    deps.onProgress?.({ done: ++done, total: works.length, label: "Writing slide" });
  };
  // The body first; the executive summary after it, from the figures the body shows (its own rule).
  await pool(
    works.filter((w) => !w.summary),
    inFlight,
    (w) => fill(w)
  );
  for (const w of works) if (!w.summary) checkWork(w, facts);
  const summaries = works.filter((w) => w.summary);
  if (summaries.length) {
    const shown = shownFigures(works, facts);
    await pool(summaries, inFlight, (w) => fill(w, shown));
  }

  deps.onStep?.(3);
  tally.start("check");
  const checkAll = () => {
    for (const w of works) {
      if (w.summary) w.raw = mendSummary(w.raw, works);
      checkWork(w, facts);
    }
    setConsistency(works, facts);
  };
  checkAll();
  // Every check's verdict, round by round, for the job's trace (a failure can be diagnosed from the record).
  const checkLog: CheckRecord[] = [];
  const logChecks = (round: number | "last") =>
    works.forEach((w, i) => {
      const failures = failuresOf(w);
      if (failures.length)
        checkLog.push({ round, slide: i + first, headline: w.planned.headline, failures });
    });
  logChecks(0);
  let rounds = 0;
  const failing = () => works.filter((w) => failuresOf(w).length);
  while (failing().length && rounds < roundsMax && tally.now() - t0 < cap && !tally.limit()) {
    rounds++;
    tally.start(`fix round ${rounds}`);
    const now = failing();
    tally.note(`${now.length} slides`);
    await pool(now, inFlight, async (w) => {
      if (!w.reply) {
        // No reply came back: ask again, fresh.
        try {
          const r = await tally.ask(w.asked, fillMax);
          w.reply = r.text;
          w.raw = withHeadline(tidy(r.data), w.planned.headline);
        } catch (e) {
          if (deps.signal.aborted) throw e;
        }
      } else {
        const msgs = repairMessages(w.asked, w.reply, failuresOf(w));
        try {
          const r = await tally.ask(msgs, fillMax);
          w.asked = msgs;
          w.reply = r.text;
          w.raw = withHeadline(tidy(r.data), w.planned.headline);
        } catch (e) {
          if (deps.signal.aborted) throw e;
        }
      }
      w.extra = [];
      if (w.summary) w.raw = mendSummary(w.raw, works);
      checkWork(w, facts);
    });
    setConsistency(works, facts);
    logChecks(rounds);
  }

  // Before a slide is left out, code takes out what its facts don't support; the slide stays when the rest passes.
  const saveUnsupported = () => {
    for (const w of works.filter((x) => failuresOf(x).length && !x.extra.length)) {
      const saved = dropUnsupported(w.raw, facts, {
        section: w.section,
        page: null,
        summary: w.summary,
      });
      if (saved) {
        w.raw = saved.slide;
        checkWork(w, facts);
      }
    }
  };
  saveUnsupported();

  // Then, before any slide is left out, one repair for the cause it still fails on (repair.ts): a headline still typing
  // a figure no fact states is rewritten once from the slide's fact list, a chart whose parts do not make the whole is
  // drawn as bars, a slide with no fact is filled again from its part. (A typed figure that a fact does state is
  // replaced by that fact's ref in checkWork, on every check.)
  const repaired: Repaired[] = [];
  const toRepair = works.filter((w) => failuresOf(w).length);
  if (toRepair.length) {
    tally.start("repair");
    tally.note(`${toRepair.length} slides`);
    const timeLeft = () => tally.now() - t0 < cap && !tally.limit();
    const own = (w: Work) => w.result?.failures ?? ["no slide came back"];
    const modelCall = async (messages: Msg[], tokens: number) => {
      try {
        return await tally.ask(messages, tokens);
      } catch (e) {
        if (deps.signal.aborted) throw e;
        return null;
      }
    };
    await pool(toRepair, inFlight, async (w) => {
      const did: string[] = [];
      const cause = causeOf(failuresOf(w)[0]!);
      if (!w.result?.ok && own(w).some((f) => causeOf(f) === "chart_sum")) {
        const r = donutToBars(w.raw);
        if (r) {
          w.raw = r.slide;
          checkWork(w, facts);
          did.push(r.did);
        }
      }
      const words = w.raw && typeof w.raw === "object" ? typedWords(own(w)) : [];
      if (!w.result?.ok && words.length && timeLeft()) {
        for (const which of words) {
          const reply = await modelCall(
            rewriteMessages(w.raw as Record<string, unknown>, which, own(w), facts),
            400
          );
          const before = String((w.raw as Record<string, unknown>)[which] ?? "");
          const said = reply ? rewrittenLine(reply.data, which) : null;
          // Kept only when it takes the figure out and nothing else (repair.ts rewriteKeeps).
          const line = said && rewriteKeeps(before, said, facts) ? said : null;
          if (line) (w.raw as Record<string, unknown>)[which] = line;
          // The rewritten headline is the row's title without the figure no fact states: later fills keep it.
          if (line && which === "headline") w.planned = { ...w.planned, headline: line };
        }
        checkWork(w, facts);
        did.push("the headline written again from the slide's own facts");
      }
      if (!w.result?.ok && !w.summary && causeOf(own(w)[0]!) === "no_fact" && timeLeft()) {
        // Wider, but never past the row's own sources.
        const wider = widerItems(facts, w.planned).filter((i) =>
          w.row.sources.includes(i.sourceId)
        );
        if (wider.length) {
          const planned = { ...w.planned, from: wider.map((x) => x.id) };
          const i = works.indexOf(w);
          const asked = fillMessages(facts, kit, {
            reader,
            slide: planned,
            index: i,
            total: works.length,
            others: headlines.filter((_, j) => j !== i),
            items: wider,
          });
          const reply = await modelCall(asked, fillMax);
          if (reply) {
            w.asked = asked;
            w.reply = reply.text;
            w.raw = withHeadline(tidy(reply.data), w.planned.headline);
            w.planned = planned;
            checkWork(w, facts);
            did.push("filled again from every figure in its part of the sources");
          }
        }
      }
      if (w.result?.ok && did.length)
        repaired.push({
          headline: plainLine(w.planned.headline, facts),
          cause,
          did: did.join("; "),
        });
    });
    saveUnsupported();
  }
  // No slide is dropped for a figure or a chart: what still fails loses only the failing element (salvage.ts), in
  // order: the figure with its whole sentence (a headline's figure with its clause), the chart (shown as its sourced
  // figures), a labelled figure that disagrees with another slide, and last a slide with nothing sourced (its headline
  // over whole sentences of its row's own material, Moe's writing). Code only, no model call.
  type Salvage = {
    w: Work;
    element: Removed["element"];
    how: Removed["how"];
    cause: Removed["cause"];
    why: string;
    figures: string[];
    /** The label of a figure two slides gave differently, and the content index of the slide whose figure was kept. */
    label?: string;
    keptIndex?: number;
  };
  const salvages: Salvage[] = [];
  const own = (w: Work) => w.result?.failures ?? ["no slide came back"];
  setConsistency(works, facts);
  // What the deck already shows (every headline, the words of the slides that pass, the tables they chart), so a
  // fallback slide shows its row's evidence once; each fallback adds what it shows (salvage.ts fallbackSlides).
  const passing = works.filter((x) => !failuresOf(x).length);
  // A table counts as shown when another slide draws most of its cells (in its blocks' data, not quoted in words).
  const passingRefs = new Set(
    passing.flatMap((x) =>
      [
        ...JSON.stringify((x.raw as { blocks?: unknown })?.blocks ?? []).matchAll(
          /"ref":"([A-Z]\d+:n\d+)"/g
        ),
      ].map((m) => m[1]!)
    )
  );
  const shown: DeckShown = {
    lines: new Set([
      ...works.map((x) => lineKey(x.planned.headline)),
      ...passing.flatMap((x) => wordsShown(x.raw).map(lineKey)),
    ]),
    tables: new Set(
      facts.items
        .filter(
          (i) =>
            /\.t\d+$/.test(i.id) &&
            i.refs.filter((r) => passingRefs.has(r)).length * 2 > i.refs.length
        )
        .map((i) => i.id)
    ),
    others: new Set(),
  };
  for (const w of works.filter((x) => failuresOf(x).length)) {
    const first1 = failuresOf(w)[0]!;
    // A slide never written because the job reached its cost or time limit says so (the limit is the reason).
    const limited = tally.limitHit && !w.raw ? `${tally.limitHit}_limit` : null;
    const cause: Removed["cause"] = limited
      ? (limited as "cost_limit" | "time_limit")
      : causeOf(first1);
    const why = limited ? `the job reached its ${tally.limitHit} limit` : plainLine(first1, facts);
    // The slide as checkWork leaves it, for the shared salvage (salvage.ts salvageSlide: the same steps as an add's).
    const read = (): Rechecked => ({
      raw: w.raw,
      failures: own(w),
      drawn: !!w.result?.check?.layout,
    });
    const at = works.indexOf(w);
    // A slide never written for the limit has no words to take a figure or a chart out of: only the text block is left.
    salvageSlide(read(), facts, {
      planned: w.planned,
      items: rowItems(facts, w.row),
      shown: {
        ...shown,
        others: new Set(works.filter((x) => x !== w).flatMap((x) => x.planned.from)),
      },
      check: (raw, step) => {
        // The text block is a full slide: an executive summary that reaches it is drawn as one, not held to the summary
        // skeleton (which would leave it with no layout, and the page silently missing from the file).
        if (step === "slide") w.summary = false;
        w.raw = raw;
        checkWork(w, facts);
        return read();
      },
      // Two slides gave one figure differently: the one on the earlier slide is kept, the later slide gives way.
      between: () => {
        for (const x of [...w.extra]) {
          const m = /^"(.+)" is .* here but .* on slide (\d+):/.exec(x);
          if (!m) continue;
          const other = Number(m[2]) - 1;
          if (!(other < at)) continue;
          const cut = removeLabelled(w.raw, m[1]!);
          if (cut) {
            w.raw = cut;
            checkWork(w, facts);
            salvages.push({
              w,
              element: "figure",
              how: "left_out",
              cause: "inconsistent",
              why: plainLine(x, facts),
              figures: [],
              label: m[1]!,
              keptIndex: other,
            });
            setConsistency(works, facts);
          }
        }
        return read();
      },
      onStep: (s) =>
        salvages.push({ w, element: s.element, how: s.how, cause, why, figures: s.figures }),
    });
    // A salvaged slide stays whatever the whole-set check says.
    w.forced = true;
  }
  logChecks("last");

  // Every planned slide is kept: the salvage above leaves each one drawable (ruling c, never drop a slide).
  const keep = works;
  const slideOf = (w: Work) => keep.indexOf(w) + first;
  const dropped: Removed[] = salvages.map((sv) => ({
    headline: plainLine(sv.w.planned.headline, facts),
    why: sv.why,
    cause: sv.cause,
    element: sv.element,
    how: sv.how,
    slide: slideOf(sv.w),
    ...(sv.label !== undefined && sv.keptIndex !== undefined
      ? { label: sv.label, kept: slideOf(works[sv.keptIndex]!) }
      : {}),
  }));
  const untraced: Untraced[] = [
    ...untracedInAnswer(facts).map((figure) => ({ figure })),
    ...titleFigures,
  ];
  // A figure taken out of a slide is untraced unless a fact states it (the report states many it typed: proof s8).
  const stated = [...facts.figures.values()].filter((f) => !inHeading(f)).map((f) => f.value);
  const isStated = (figure: string) => {
    const read = readFigure(figure);
    return (
      read.kind === "number" &&
      stated.some((v) => v === read.value || Math.abs(v - read.value) <= Math.abs(v) * 1e-6)
    );
  };
  for (const sv of salvages)
    for (const figure of sv.figures) {
      const page = slideOf(sv.w);
      if (!isStated(figure) && !untraced.some((u) => u.figure === figure && u.page === page))
        untraced.push({ figure, page });
    }

  const plan: SlidePlan = {
    version: 1,
    cover,
    // The deck's title is the analyst's (MakeOptions.title, already in facts.title): no planner names it.
    title: facts.title,
    look: deckLook,
    ...(opts.labPalette ? { labPalette: opts.labPalette } : {}),
    reader,
    question: facts.question,
    ...(opts.thesis?.trim() ? { thesis: opts.thesis.trim().slice(0, 300) } : {}),
    date: opts.date ?? dateWords(new Date(tally.now())),
    asked: total,
    sections: [],
    slides: keep.map(
      (w): PlanSlide => ({
        section: w.section,
        summary: w.summary,
        planned: w.planned,
        slide: w.raw,
      })
    ),
    // What was taken out, in the analyst's words, only when something was. The count is the outline's, always.
    countNote:
      [
        removedNote(dropped),
        titleNote(
          keep
            .filter((w) => w.row.signed)
            .map((w) => ({
              page: slideOf(w),
              signed: cleanWords(w.row.title),
              built: String(
                (w.raw as { headline?: unknown } | null)?.headline ?? w.planned.headline
              ),
            })),
          facts
        ),
      ]
        .filter(Boolean)
        .join(" ") || null,
    dropped,
    ...(repaired.length ? { repaired } : {}),
    untraced,
    problems: [],
  };

  tally.start("draw");
  // A slide whose message and chart form disagree is a note on the job, never a failure (message-blocks.ts).
  const offMessage = mismatchedSlides(plan.slides);
  if (offMessage.length)
    tally.note(
      `message and block disagree on page${offMessage.length > 1 ? "s" : ""} ${offMessage.map((i) => i + first).join(", ")}`
    );
  throwIfStopped(deps.signal);
  let built = await buildFile(plan, facts);
  preview(deps, built.pages);

  throwIfStopped(deps.signal);
  // The design check: the look at every drawn page and one fix round on what it finds. What is left, and whether it
  // ran at all, goes to the job's outcome for Moe (design-check.ts); a check that fails never fails the deck.
  let designCheck: DesignCheck;
  if (!deps.render || !deps.review) designCheck = notRun("renderer");
  else if (tally.limit()) designCheck = notRun("budget");
  else {
    deps.onStep?.(4);
    tally.start("render + review");
    const looked = built.pages.map((p) => p.page).filter((p) => p >= first);
    const firstLook = await look(plan, facts, looked, deps, tally).catch((err) => {
      if (deps.signal.aborted) throw err;
      return notLookedAt(plan);
    });
    if (!firstLook) designCheck = notRun("renderer");
    else if (!firstLook.flags.length && looked.every((p) => firstLook.unchecked.includes(p)))
      designCheck = notRun("failed");
    else {
      const flags = firstLook.flags;
      const changed: number[] = [];
      let again: Looked | null = null;
      const fixRound =
        flags.length > 0 && rounds < roundsMax && tally.now() - t0 < cap && !tally.limit();
      if (fixRound) {
        rounds++;
        tally.start(`fix round ${rounds} (visual)`);
        const byPage = new Map<number, string[]>();
        for (const f of flags)
          byPage.set(f.page, [...(byPage.get(f.page) ?? []), visualFailure(f)]);
        await pool([...byPage], inFlight, async ([page, texts]) => {
          const s = plan.slides[page - first];
          const w = keep[page - first];
          if (!s || !w) return;
          const msgs = repairMessages(w.asked, w.reply, texts);
          try {
            const r = await tally.ask(msgs, fillMax);
            // The look's fix keeps the slide's headline as it stands (the row's title, after any figure was cut).
            const raw = withHeadline(
              tidy(r.data),
              String((s.slide as { headline?: unknown }).headline ?? s.planned.headline)
            );
            const res = checkSlide(raw, facts, { section: s.section, page, summary: s.summary });
            if (res.ok) {
              s.slide = raw;
              changed.push(page);
            }
          } catch (e) {
            if (deps.signal.aborted) throw e;
          }
        });
        // A change must keep the whole set consistent; else the slide keeps its earlier version.
        const set = consistencyFailures(
          plan.slides.map((s, index) => ({ index, raw: s.slide, summary: s.summary })),
          facts
        );
        for (const page of [...changed]) {
          if (set.get(page - first)?.length) {
            plan.slides[page - first]!.slide = keep[page - first]!.raw;
            changed.splice(changed.indexOf(page), 1);
          }
        }
        if (changed.length) {
          throwIfStopped(deps.signal);
          built = await buildFile(plan, facts);
          preview(deps, built.pages);
          throwIfStopped(deps.signal);
          tally.start("render + review (changed pages)");
          // A second look that can't be drawn confirms nothing: the changed pages keep their first findings.
          again = await look(plan, facts, changed, deps, tally).catch((err) => {
            if (deps.signal.aborted) throw err;
            return null;
          });
        }
      }
      const out = designCheckOf({ looked, first: firstLook, fixRound, changed, again });
      designCheck = out.check;
      plan.problems = rankFindings(out.residue);
    }
  }
  tally.end();
  // Lab: verify layout vs template defaults after fill — record only, never override.
  if (
    deps.onLabVerify &&
    (opts.labTemplate?.slides.length ||
      rows.some((r) => r.labSkeleton || r.labBlocks?.length || r.labForceLayout))
  ) {
    try {
      const template = opts.labTemplate ?? {
        name: "rows",
        slides: rows.map((r, i) => ({
          i: i + 1,
          title: r.title,
          ...(r.labSkeleton ? { skeleton: r.labSkeleton } : {}),
          ...(r.labBlocks?.length ? { blocks: r.labBlocks } : {}),
          ...(r.labNeeds ? { needs: r.labNeeds } : {}),
        })),
      };
      // A library record is graded by each row's pick against its DRAWN slide (lab-structure.ts), not by position.
      const verifyRows = library.length
        ? gradeByPick({
            slides: keep.map((w) => ({ planned: w.planned, slide: w.raw })),
            library,
            forced: forceLayout,
            thin: thinOfFilledSlide,
          })
        : verifyLabPlan({
            planned: keep.map((w) => w.planned),
            template,
            filled: keep.map((w) => w.raw),
            forced: forceLayout,
          });
      deps.onLabVerify({ rows: verifyRows, forced: forceLayout });
    } catch {
      // Lab verify must never stop the file.
    }
  }
  return {
    plan,
    pages: built.pages,
    pptx: built.pptx,
    usd: tally.usd,
    timings: tally.timings,
    designCheck,
    log: {
      facts: [...facts.factLog.values()],
      checks: checkLog,
      // A comparison word the figures do not bear out, on the slides kept: for the trace, not a failure.
      doubts: works.flatMap((w, i) =>
        failuresOf(w).length
          ? []
          : comparisonDoubts(w.raw, facts).map((d) => ({
              ...d,
              slide: i + first,
              headline: w.planned.headline,
            }))
      ),
    },
  };
}
