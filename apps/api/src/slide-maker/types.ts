/**
 * The slide maker's contract: the slide plan (one plan, two outputs: the HTML preview and the PowerPoint), what the
 * maker needs from outside, and what it hands back.
 */
import type { DesignPalette, SlideLayout } from "@simplesurface/shared/design";
import type { chatJSON } from "../moe-next/llm.js";
import type { Removed, Repaired } from "./causes.js";
import type { Doubt, FactVerdict } from "./claims.js";
import type { ModelKey } from "../moe-next/models.js";
import type { FactsInput } from "./facts.js";
import type { PlannedSlide } from "./prompts.js";
import type { SlideSeen } from "./splice.js";
import type { SlideLook } from "./theme.js";

/** One content slide of the plan. `slide` is the design library's storyboard slide (SlideSchema JSON) that passed
 *  every check; code lays it out the same way for the preview and the file. */
export type PlanSlide = {
  /** The section it sits in (its eyebrow). */
  section: string;
  /** The executive summary (the summary skeleton). */
  summary: boolean;
  /** What the planner asked for (kept so an edit refills from the same plan). */
  planned: PlannedSlide;
  slide: unknown;
};

export type Untraced = {
  /** The figure as written. */
  figure: string;
  /** The page it was meant for (1 is the cover), when a slide asked for it; absent for a figure only the chat
   *  answer wrote. */
  page?: number;
};

export type SlidePlan = {
  version: 1;
  /** False when the analyst asked for one slide: that slide alone. Absent means a cover. */
  cover?: boolean;
  title: string;
  /** The look the deck is drawn in (decks S5); absent on a plan saved before it: classic. Edits keep it. */
  look?: SlideLook;
  /**
   * Lab template-reader only: the uploaded template's palette and font (template-reader/template-look.ts labPaletteOf),
   * drawn over the look's theme (theme.ts paletteOf) on every page, now and in every later edit. Absent on every normal
   * deck: the look's theme alone.
   */
  labPalette?: DesignPalette;
  /** Who reads it, in the analyst's words (null when they gave none: no template reader on the cover). */
  reader: string | null;
  /** The question the slides answer (the cover's subtitle). */
  question: string | null;
  /** The deck's one answer, the governing thought (Phase 1; S6 sets it, and it becomes the cover subtitle). Absent today. */
  thesis?: string;
  /** "13 October 2026", fixed when made so a rebuild draws the same cover. */
  date: string;
  /** Pages the analyst asked for, the cover included (null when they gave no count). */
  asked: number | null;
  sections: { title: string; point?: string }[];
  slides: PlanSlide[];
  /** Why the count differs from the ask, and what was done about the slides at risk (the causes of those left out, the
   *  repairs that kept others), in plain words; null when nothing was left out or repaired and the count is within one. */
  countNote: string | null;
  /** What was taken out of the plan, for the record: each entry is a figure or a chart of a numbered slide (or, last, a slide's
   *  own content), with its cause (causes.ts). No slide is dropped for a figure or a chart. */
  dropped: Removed[];
  /** Slides a repair kept that would have been left out, with what was done. Absent when none. */
  repaired?: Repaired[];
  /** Figures that trace to no fact: never on a slide; the chat's handover line names them. */
  untraced: Untraced[];
  /**
   * What is still worth a look after the rounds (the design check's findings that remained): high before medium, then
   * by page, at most 8 (design-check.ts rankFindings). Plans saved before 3 Nov hold `{page, text}` only.
   */
  problems: DesignFinding[];
  /** True when the pages could not be drawn for the visual review (the Document Server was down): the card says so. */
  unreviewed?: boolean;
};

/**
 * The plan with the facts it was made from (saved together: an edit lays out against the same facts).
 *   made   each slide's fingerprint as the file was saved (splice.ts slideHashes): only whether the file is still byte
 *          for byte as Moe wrote it (a new title is laid out again on such a file alone).
 *   drawn  what Moe drew on each plan slide, by its row in the plan: its words and how many pictures and charts it holds,
 *          as of the last time Moe wrote that slide (made, refilled, added, or its words changed). A slide that reads
 *          otherwise now was changed by hand. A change that leaves a slide as it is carries its record over unchanged,
 *          never read again from the file (which holds the analyst's edits). Null: no record (an older deck's gap),
 *          read as the analyst's layout. Absent on files made before it was kept: read from the file the plan came in.
 */
export type PlanFile = {
  plan: SlidePlan;
  facts: FactsInput;
  made?: string[];
  drawn?: (SlideSeen | null)[];
};

/** One thing the design check saw on a drawn page (low-severity flags are dropped), with its suggested fix. */
export type DesignFinding = {
  page: number;
  text: string;
  /** The change the check suggests, in its own words (at most 120 characters); absent when it gave none. */
  fix?: string;
  severity: "high" | "medium";
};

/**
 * What the design check did on one job, for the job's outcome (Moe reads it: design-check.ts designCheckSummary).
 * Counts are literal: `found` is the first look's findings, `fixed` how many fewer the fix round's second look saw on
 * the pages it changed (page by page, never below 0), `left` every finding that remained (the list holds 8).
 */
export type DesignCheck =
  | {
      ran: false;
      /** renderer: the pages could not be drawn (no Document Server here, or it was down); budget: the job had
       *  reached its cost or time limit before the look; failed: every review call failed. */
      why: "renderer" | "budget" | "failed";
    }
  | {
      ran: true;
      /** The pages looked at (every slide after the cover, or the slides an edit wrote). */
      looked: number[];
      found: number;
      /** True when the fix round ran on the findings. */
      fixRound: boolean;
      /** The pages the fix round changed (and kept). */
      changed: number[];
      fixed: number;
      /** The pages where the second look saw fewer findings than the first. */
      fixedOn: number[];
      left: number;
      /** The pages those findings are on. */
      leftOn: number[];
      /** Pages whose review call failed: not looked at. */
      unchecked: number[];
      /** What remained, ranked, at most 8. */
      findings: DesignFinding[];
    };

export type StepTiming = {
  step: string;
  ms: number;
  usd: number;
  calls: number;
  note?: string;
  /** The model the step's calls asked for, when a call named its own (Tally.ask's `opts.model`, simpleslides). */
  model?: string;
};

/** A slide no block fits (an unusual chart): made by the model as code in the locked box (feat/file-box). Not wired
 *  yet; the planner is offered the option only when a maker is given. */
export type CustomSlideMaker = (req: {
  headline: string;
  why: string;
  facts: string;
  signal: AbortSignal;
}) => Promise<{ pptx: Buffer; png?: Buffer } | null>;

export type MakerDeps = {
  model: { chatJSON: typeof chatJSON };
  /** The writer's model (the tier's slides model, models.ts TIERS); default defaultSlideModel(), the casual one. */
  slideModel?: ModelKey;
  signal: AbortSignal;
  /** Moves the progress line to `SLIDE_STEPS[index]`. */
  onStep?: (index: number) => void;
  onProgress?: (p: { done: number; total: number; label?: string }) => void;
  /** Every paid call's provider cost as it lands. */
  onSpend?: (usd: number) => void;
  /** The preview, as soon as the plan is checked and laid out (before the file is built). */
  onPreview?: (pages: PreviewPage[]) => void;
  /** Draws a .pptx's pages as PNGs (the Document Server), when this server has one. */
  render?: (pptx: Buffer) => Promise<{ n: number; png: Buffer }[]>;
  /**
   * Looks at rendered pages and says what is visibly wrong (visual-review.ts visualReview): its flags, and the pages
   * whose call failed (`failed`, not looked at). It never throws for a failed call; a throw counts the same.
   */
  review?: (
    images: { n: number; png: Buffer }[],
    /** The review's provider cost, for the trace's own step (the caller counts it once). */
    onUsd?: (usd: number) => void
  ) => Promise<{
    flags: { slide: number; severity: string; message: string; fix?: string }[];
    failed?: number[];
  }>;
  custom?: CustomSlideMaker;
  /**
   * True once the job has spent its cost limit (the runner's soft stop): the maker makes no more model calls, hands over
   * what is written, and gives the slides not yet written their part's own sentences. Absent: no limit.
   */
  overBudget?: () => boolean;
  /** Test seam. */
  now?: () => number;
  /**
   * Lab / job recorder: PlannedSlide[] right after planOutline (pre-fill). Optional; a throw must not stop Make.
   */
  onPlanned?: (p: { slides: PlannedSlide[] }) => void;
  /** Lab: layout verify after fill (match / departure / thin). Never overrides. */
  onLabVerify?: (p: {
    rows: {
      slide: number;
      matched: boolean;
      departed: boolean;
      reasonGiven: boolean;
      thin: boolean;
      thinNote?: string;
      forced?: boolean;
      planned: { skeleton: string; blocks: string[]; followed?: boolean; why?: string };
      expected: { skeleton?: string; blocks?: string[] };
    }[];
    forced?: boolean;
  }) => void;
};

/** One page as the preview draws it (design/render.tsx DesignedSlide) and the file holds it. */
export type PreviewPage = { page: number; layout: SlideLayout };

/** One slide's failures after a round of checks (round 0 is the first fill; "last" after code's final mends). */
export type CheckRecord = {
  round: number | "last";
  slide: number;
  headline: string;
  failures: string[];
};

/** A thing code doubts on a slide that was kept: logged on the job's trace, never a failure (yet). */
export type SlideDoubt = Doubt & { slide: number; headline: string };

export type MakeResult = {
  plan: SlidePlan;
  pages: PreviewPage[];
  pptx: Buffer;
  usd: number;
  timings: StepTiming[];
  /** Every declared fact's verdict and every round's check failures: kept on the job's trace. */
  log?: { facts: FactVerdict[]; checks: CheckRecord[]; doubts?: SlideDoubt[] };
  /** What the design check did (absent when there was nothing to look at: an edit that wrote no slide). */
  designCheck?: DesignCheck;
};
