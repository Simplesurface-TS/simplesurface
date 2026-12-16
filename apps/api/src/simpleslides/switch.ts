/**
 * The simpleslides switch, its estimate and its settings, apart from the maker so the offer's quote
 * (document-agents/pptx.ts) can read them without importing the maker.
 */
import { defineNumber } from "../moe-content/store.js";
import { picturesAllowed } from "./pictures.js";
import { slidePictureWorstUsd } from "./picture-draw.js";
import { DEFAULT_TIER, modelFor, primaryPriceOf, type Tier } from "../moe-next/models.js";

/** 1 makes a new deck from its outline as HTML pages; 0 (the default) keeps today's .pptx path exactly. */
const simpleslidesSetting = defineNumber("setting:slides.simpleslides", 0);
export const simpleslidesOn = (): boolean => simpleslidesSetting() === 1;

/**
 * Deck latency PR 2 (option A, 27 Nov): 1 makes a new deck openable as soon as its slides are written (the job saves it
 * then), while the editor, the look and its fix rounds finish behind it and are applied only to slides nobody changed
 * meanwhile (polish.ts). 0 (the default, and live until walked) keeps today's path exactly: the deck is saved once, at
 * the end. A Bench switch (moe-content/service.ts SWITCHES), so live can turn it off without a deploy.
 */
const earlyOpenSetting = defineNumber("setting:slides.early_open", 0);
export const earlyOpenOn = (): boolean => earlyOpenSetting() === 1;

/* ── The roles' effort (step B) ─────────────────────────────────── */

const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];
/** 1 low, 2 medium, 3 high: the Bench shows the names (settings are whole numbers). */
const effortOf = (n: number): Effort => EFFORTS[Math.min(3, Math.max(1, n)) - 1]!;
const effortWrite = defineNumber("setting:slides.effort_write", 3);
const effortPlan = defineNumber("setting:slides.effort_plan", 2);
/** The effort a page's call (and its fix round) asks for, on any lab. */
export const writeEffort = (): Effort => effortOf(effortWrite());
/** The effort the planning call asks for, on any lab. */
export const planEffort = (): Effort => effortOf(effortPlan());

/**
 * 3.5.1: how hard the reviewer (the look, model:slides_look) and the editor (model:slides_edit) think, so every role's
 * effort is the Bench's. 0, the default: no effort asked, exactly the call made before (the host's own; low on an
 * OpenAI model); 1 low, 2 medium, 3 high, on any lab.
 */
const effortLook = defineNumber("setting:slides.effort_look", 0);
const effortEdit = defineNumber("setting:slides.effort_edit", 0);
const effortOrNone = (n: number): Effort | undefined =>
  Math.round(n) >= 1 ? effortOf(Math.round(n)) : undefined;
/** The look's call options for its effort: none at 0 (unchanged), else `{ effort }`. */
export const lookEffort = (): { effort?: Effort } => {
  const e = effortOrNone(effortLook());
  return e ? { effort: e } : {};
};
/** The editor's call options for its effort: none at 0 (unchanged), else `{ effort }`. */
export const editEffort = (): { effort?: Effort } => {
  const e = effortOrNone(effortEdit());
  return e ? { effort: e } : {};
};

/* ── Writing in order (step B) ──────────────────────────────────── */

/** Pages written at once after the first batch (the cover and two slides set the voice): 1 to 6. */
export const batchSize = defineNumber("setting:slides.batch_size", 3);

/**
 * The time a deck may take before no call is made and what is written is handed over: a base (the plan and the first
 * batch) plus a time per page. Pages are written in order now, a batch at a time, so a deck takes longer than the old
 * parallel pool: at high effort a page's call and its fix round take about two minutes, and a batch of three runs at
 * once, so about 45 s a page in all. 10 pages: 4 + 8 = 12 min; 40 pages: 4 + 30 = 34 min.
 */
const timeBase = defineNumber("setting:slides.simpleslides_time_base_ms", 240_000);
const timePerPage = defineNumber("setting:slides.simpleslides_time_per_page_ms", 45_000);
export const simpleslidesTimeMs = (pages: number): number =>
  timeBase() + timePerPage() * Math.max(1, pages);

/**
 * About how long a deck takes in all, for the card's time left (never a limit): the reading, planning and writing at a
 * time per slide, the cover included, then the finishing step (the editor, the look and its fix rounds) at the time it
 * is given (`finishMs`: setting:slides.look_time_ms, make.ts finishDeadline). 17 Nov staging decks: 10 to 12 slides
 * took 7 to 9 minutes in all, about 40 s a slide; live 23 Nov an 11-slide deck was told about 7 minutes and took 10 to
 * 15, most of it finishing. The time a slide is now for the writing alone (NOT yet measured apart on live): the card's
 * medians replace this once three decks have finished (lib/file-job-timing.ts).
 */
const expectPerSlide = defineNumber("setting:slides.expect_per_slide_ms", 30_000);
/** The time a slide on its own (ms), for a deck's pace before any deck of its kind has finished (file-jobs deckPace). */
export const expectPerSlideMs = (): number => expectPerSlide();
/**
 * prelive-2 (8 Dec walk: "About 5-8 minutes to change 1 slide"): about how long a deck CHANGE takes, for its card before
 * three changes have finished in the workspace (file-jobs deckPace): a base every change has, and a time a slide it
 * writes. A change looks again only at the pages it changed, so a new deck's finishing time (look_time_ms) is never its
 * base. Sized to real changes on $ (staging 6-7 Dec: 18-34 s for one or two slides).
 */
export const changeBaseMs = defineNumber("setting:slides.change_base_ms", 25_000);
export const changePerSlideMs = defineNumber("setting:slides.change_per_slide_ms", 15_000);
export const simpleslidesExpectedMs = (slides: number, finishMs = 0): number =>
  Math.max(60_000, expectPerSlide() * Math.max(1, slides)) + Math.max(0, finishMs);

/* ── The page's furniture (G1) ──────────────────────────────────── */

/** Sources a page's foot names before "+N more"; the deck's Sources slide lists them all. */
const sourceLimitSetting = defineNumber("setting:slides.source_limit", 3);
export const sourceLimit = (): number => Math.max(1, Math.round(sourceLimitSetting()));

/** 1: a line chart's value axis starts at zero (today's rule); 0: it is cut round the data. */
const lineZeroSetting = defineNumber("setting:slides.line_zero", 1);
export const lineZero = (): boolean => lineZeroSetting() !== 0;

/* ── Money ──────────────────────────────────────────────────────── */

/**
 * A page's calls in tokens, at the writer's prices (NOT yet measured on a paid run). A page's call reads the system
 * prompt (prompt:slides.WRITE with the figure lines, about 2,500), the outline and the plan (about 1,200), the slides
 * already written (about 1,200 each: on average half the deck before it), its facts (about 1,500) and its example's full
 * HTML (about 1,300). It writes the page's JSON (about 2,000) and, at high effort, thinks about as much again twice over.
 * A fix round reads all that again with the reply and the check's sentences, and writes the page again. About half the
 * pages are expected to take one.
 */
const PAGE = {
  inTok: 6_500,
  earlierTok: 1_200,
  outTok: 6_000,
  fixExtraTok: 3_000,
  fixRate: 0.5,
} as const;
/** The planning call: the brief, the outline, the facts digest and the catalogue in; the plan and its thinking out. */
const PLAN_CALL = { inTok: 10_000, outTok: 4_500 } as const;

/**
 * Step D's calls (look.ts), NOT yet measured on a paid run. The look reads every page as a picture (about 1,500 tokens
 * each, the list price's count) with its text (title, figures with their sentences, code's measures: about 300), and the
 * brief, the plan and the checklist (about 2,500); it writes its verdicts (about 4,000, no thinking on the eyes'
 * model). About 40% of pages are expected to go back in the first fix round, each fix reading the page's call with the
 * whole deck before it, its current JSON, the issues and its picture, and writing the page again at the writer's
 * effort; each fixed page is looked at again. A second round (the serious tier's) takes about half as many pages.
 */
const LOOK = { pageTok: 1_800, baseTok: 2_500, outTok: 4_000, againOutTok: 2_000 } as const;
const FIX = { extraTok: 4_000, rate: 0.4, second: 0.5 } as const;
/**
 * The editor's call (edit.ts), NOT yet measured on a paid run: its brief (about 700 tokens) and each page's words as
 * JSON (about 350 in), and the same words back (about 400 out, a little more for the JSON around them).
 */
const EDIT = { baseTok: 700, pageInTok: 350, pageOutTok: 400 } as const;
/** The rounds the estimate counts on per tier (setting:slides.fix_rounds' defaults; the loop reads the Bench's). */
const ROUNDS: Record<Tier, number> = { casual: 1, serious: 2 };

/**
 * What a simpleslides deck of `slides` pages (its rows plus the cover) is derived to cost, before it runs: 4¢ for the
 * job, the planning call, and per written page its call plus its share of a fix round, with the earlier slides' context
 * growing page by page, on the tier's writer; then step D: one look over every page on the tier's eyes, the expected
 * fixes on the fixer, and the look again at the fixed pages. On gpt-6.1-sol ($2 in, $10 out a million) the writing of
 * a 10-slide deck comes to about $1.30 with no cached input, and the look and one fix round on Claude Sonnet 5.5 (the
 * same prices) about $0.50 more: about $1.80 casual, about $2.00 serious (two rounds). The editor's one call over the
 * deck's words adds about 6¢ on Claude Sonnet 5.5. OpenAI caches the shared prefix (the system prompt, the plan, the
 * earlier slides), which the derivation does not count on.
 */
export function derivedSimpleSlidesUsd(slides: number, tier: Tier = DEFAULT_TIER): number {
  const pages = Math.max(0, slides - 1);
  const p = primaryPriceOf(modelFor(tier, "slides_write"));
  const plan = primaryPriceOf(modelFor(tier, "slides_plan"));
  const fixer = primaryPriceOf(modelFor(tier, "slides_fix"));
  const eyes = primaryPriceOf(modelFor(tier, "slides_look"));
  const editor = primaryPriceOf(modelFor(tier, "slides_edit"));
  const at = (q: { in: number; out: number }, inTok: number, outTok: number) =>
    (inTok * q.in + outTok * q.out) / 1e6;
  let write = 0;
  for (let k = 0; k < pages; k++) {
    const inTok = PAGE.inTok + PAGE.earlierTok * k;
    write +=
      at(p, inTok, PAGE.outTok) +
      PAGE.fixRate * at(p, inTok + PAGE.outTok + PAGE.fixExtraTok, PAGE.outTok);
  }
  let look = at(eyes, LOOK.baseTok + LOOK.pageTok * pages, LOOK.outTok);
  const fixIn = PAGE.inTok + PAGE.earlierTok * pages + PAGE.outTok + FIX.extraTok;
  let share = FIX.rate;
  for (let r = 0; r < ROUNDS[tier]; r++, share *= FIX.second) {
    const n = share * pages;
    look +=
      n * at(fixer, fixIn, PAGE.outTok) +
      at(eyes, LOOK.baseTok + LOOK.pageTok * n, LOOK.againOutTok);
  }
  const edit = at(editor, EDIT.baseTok + EDIT.pageInTok * pages, EDIT.pageOutTok * pages);
  return 0.04 + at(plan, PLAN_CALL.inTok, PLAN_CALL.outTok) + write + edit + look;
}

/**
 * The most a 10-slide HTML deck may cost us, per tier, in cents (Bench): the job's hard cap is set from it. $3.00 casual
 * and $4.00 serious (17 Nov, founder's go; were $2.00 and $3.00): the first staging decks cost 62-74¢ each to make, well
 * under the derived worst case above (about $1.90 casual, $2.10 serious with the editor), but the look's fix rounds
 * reserve each call's worst case before they start, so the old casual cap left the fixer almost no room. The cap still
 * cuts the last calls, never the decision slides, which are written before the look.
 */
const capCents: Record<Tier, () => number> = {
  casual: defineNumber("setting:slides.simpleslides_cap_cents.casual", 300),
  serious: defineNumber("setting:slides.simpleslides_cap_cents.serious", 400),
};
/** The job's cap factor (lib/file-jobs.ts setting:jobs.cap_factor_pct's default): the cap is 1.5× the estimate. */
const CAP_FACTOR = 1.5;

/**
 * What a simpleslides deck is estimated to cost us, before it runs: the tier's Bench cap for a 10-slide deck, sized to
 * this deck as (slides + 2) / 12 of it (two slides' worth of fixed calls: the job and the plan), over the job's cap
 * factor. The offer's balance gate, the job's hard cap (1.5× it) and the sign-off read it exactly as they read the
 * .pptx one, so a 10-slide deck's cap is the Bench figure.
 */
export const estimateSimpleSlidesUsd = (slides: number, tier: Tier = DEFAULT_TIER): number =>
  ((capCents[tier]() / 100) * ((Math.max(1, slides) + 2) / 12)) / CAP_FACTOR + picturesWorstUsd();

/**
 * The most Moe's pictures can cost one deck (23 Nov): the Bench's count (0 while setting:slides.pictures.enabled is
 * off) times the most one picture can cost at the image engine's model, quality and price cap. Counted whole in the
 * estimate, so the card's "Up to $X" (1.5× it) holds every picture with room to spare; a deck that draws none is still
 * charged only what it spent.
 */
export const picturesWorstUsd = (): number => picturesAllowed() * slidePictureWorstUsd();

/** A page's reply is HTML in JSON: several times a storyboard's size (plan-inputs §5: about 3,500 tokens). */
export const htmlTokens = defineNumber("setting:slides.simpleslides_tokens", 6_000);
/** The plan's reply: one row per outline row, about 120 tokens each (40 rows: about 5,000). */
export const planTokens = defineNumber("setting:slides.plan_tokens", 8_000);
