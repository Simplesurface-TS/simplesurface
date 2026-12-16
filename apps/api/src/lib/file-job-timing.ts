/**
 * F1 timer (code stream, 18 Nov 2026): how long a running file has left, from what recent files of its kind took.
 *
 * A job records when each of its stages started (JobDetail.stages, by step index: the steps its card already names).
 * When it starts, the runner reads the recent jobs of its kind that finished made (the analyst's workspaces: the table's
 * row security) and keeps each stage's median time per slide (JobDetail.stageEstimates): every stage of a deck grows with
 * its slides (the plan, the pages, the editor and the look), so a big deck is never "taking longer" for being big; a
 * change to a deck grows only in its writing step (scalesWithSlides). A file that is not a deck counts as one. With too few finished jobs to go on, the card keeps the whole-job estimate it had.
 *
 * The card shows the stage first ("Planning 24 slides", "Writing slide 12 of 24"), then "about 2 min left". Its words
 * are content (copy:jobs.RUNNING_LINE). Another file's stage is its own step's name. Past the usual time another file
 * says "Taking longer than usual · <stage>"; a deck says it only once it has stalled (deck-progress, 8 Dec: `stalled`).
 * The line never counts up.
 */
import type { FileFormat, FileJob, RunningWords } from "@simplesurface/shared";
import { defineTable, fill } from "../moe-content/store.js";

/** The running line's words: the count beside a deck's stage, the time left, and past the usual time. */
const runningWords = defineTable("copy:jobs.RUNNING_LINE", {
  count: "{{done}} of {{total}}",
  under: "under a minute left",
  one: "about a minute left",
  many: "about {{n}} min left",
  hours: "more than an hour left",
  over: "Taking longer than usual · {{stage}}",
  over_plain: "Taking longer than usual",
  // deck-progress (8 Dec): a deck's stage in words, from what its job reports (deckStage).
  deck_plan: "Planning {{n}} slides",
  deck_plan_new: "Planning {{n}} new slides",
  deck_plan_new_one: "Planning the new slide",
  deck_plan_change: "Planning the changes",
  deck_write: "Writing slide {{n}} of {{total}}",
  deck_write_all: "Writing {{total}} slides · {{done}} done",
  deck_write_all_start: "Writing {{total}} slides",
  deck_write_start: "Writing the slides",
  deck_check: "Checking the slides",
  deck_save: "Saving",
});

/** How many recent finished jobs of a kind the medians are taken from, and how many they need at least. */
export const HISTORY_JOBS = 20;
const MIN_JOBS = 3;
/** A stage is past its usual time once it has run this much longer than its median: 25% more, and 20 s. */
const OVER_FACTOR = 1.25;
const OVER_GRACE_S = 20;
/** The least a stage still running is said to have left, until it is past its usual time. */
const STAGE_FLOOR_S = 20;
/** How long a file of each format takes when nothing better is known: the card's guess before the medians. */
const TYPICAL_SECONDS: Record<FileFormat, number> = { pptx: 60, docx: 45, xlsx: 210 };

/** What a job's times are compared within: its format, a deck made as HTML pages, a change to a file made earlier. */
export type TimingKind = { format: FileFormat; deck: boolean; edit: boolean };

export function timingKind(format: FileFormat, answers: Record<string, string>): TimingKind {
  return { format, deck: answers.deck === "simpleslides", edit: !!answers.edit };
}

/**
 * A deck's slides (its outline's rows and the cover); a change to a simpleslides deck, the slides it writes (each slide
 * changed or added; a slide removed or moved is not written); else 1. deck-progress (8 Dec): a change counted as one,
 * so a 14-slide change was timed against the medians of one-slide edits and was "taking longer" within minutes. A
 * change to a .pptx made the older way still counts as one (review-1415 B1: its timing is as before).
 */
export function sizeOf(answers: Record<string, string>): number {
  try {
    if (answers.edit && answers.deck === "simpleslides") {
      const edit: unknown = JSON.parse(answers.edit);
      const changes = (edit as { changes?: unknown } | null)?.changes;
      const written = Array.isArray(changes)
        ? changes.filter((c: { kind?: unknown } | null) => {
            const kind = c?.kind ?? "change";
            return kind === "change" || kind === "add";
          }).length
        : 0;
      return Math.max(1, written);
    }
    const rows: unknown = JSON.parse(answers.outline ?? "null");
    if (Array.isArray(rows) && rows.length) return rows.length + 1;
  } catch {
    // An outline that is not JSON: the file counts as one.
  }
  return 1;
}

/**
 * Whether step `index`'s time grows with the job's slides. A change to a simpleslides deck: only its writing step (step
 * 2); its reading, planning and checking take about as long whatever it writes (review-1415 M1: a 14-slide change, its
 * look timed as 14 one-slide looks, said "about 38 min left" for a 6-minute job). Every other job: each step.
 */
export function scalesWithSlides(answers: Record<string, string>, index: number): boolean {
  if (answers.edit && answers.deck === "simpleslides") return index === 2;
  return true;
}

/** The stage starts after stage `index` started at `at`; a stage the job skipped starts (and ends) at the same moment. */
export function markStage(
  stages: readonly string[] | undefined,
  index: number,
  at: Date
): string[] {
  const out = [...(stages ?? [])];
  const iso = at.toISOString();
  while (out.length <= index) out.push(iso);
  return out;
}

/** One finished job of the kind, as the medians read it. */
export type FinishedTiming = { stages: string[]; finishedAt: Date; size: number };

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Each of `steps` stages' median time per slide (ms), from recent jobs of the kind that finished made; null with fewer
 * than three of them. A stage a job never reached took it no time. A stage that does not grow with the slides
 * (`scaled` false: scalesWithSlides) keeps its whole time.
 */
export function stageEstimates(
  history: readonly FinishedTiming[],
  steps: number,
  scaled: (index: number) => boolean = () => true
): number[] | null {
  const per: number[][] = Array.from({ length: steps }, () => []);
  let jobs = 0;
  for (const h of history) {
    const starts = h.stages.map((s) => Date.parse(s));
    const end = h.finishedAt.getTime();
    if (!starts.length || starts.some((t) => Number.isNaN(t)) || Number.isNaN(end)) continue;
    const size = Math.max(1, h.size);
    jobs += 1;
    for (let i = 0; i < steps; i++) {
      if (i >= starts.length) {
        per[i]!.push(0);
        continue;
      }
      const next = i + 1 < starts.length ? starts[i + 1]! : end;
      per[i]!.push(Math.max(0, next - starts[i]!) / (scaled(i) ? size : 1));
    }
  }
  if (jobs < MIN_JOBS) return null;
  return per.map((xs) => Math.round(median(xs)));
}

/** deck-progress: about how long a deck takes for its slides, said before it starts (FileOffer.pace). */
export type Pace = { baseSeconds: number; perSlideSeconds: number; low: number; high: number };

const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
};

/** The band either side of the line a pace always gives at least: a guess is never said as one exact minute. */
const PACE_LOW_MAX = 0.85;
const PACE_HIGH_MIN = 1.15;

/** A job whose time a slide is more than this many times the median's is left out of the pace (a stuck job, say). */
const PACE_OUTLIER = 3;
/** The pace's time a slide is never more than this many times the setting's (expect_per_slide_ms). */
const PACE_PER_SLIDE_CAP = 4;

/** The wide band a first pace (firstPace) gives either side of its line. */
const FIRST_LOW = 0.8;
const FIRST_HIGH = 1.3;

/**
 * About how long a deck of the kind takes before three of its kind have finished (paceOf is null), from the settings (ms):
 * a new deck's base is its finishing step's time (setting:slides.look_time_ms) and its time a slide the writing's
 * (expect_per_slide_ms); a change's (`edit`) are its own (change_base_ms, change_per_slide_ms). prelive-2: a change
 * took a new deck's finishing time as its base, and one slide read "About 5-8 minutes".
 */
export function firstPace(
  edit: boolean,
  ms: { lookMs: number; perSlideMs: number; changeBaseMs: number; changePerSlideMs: number }
): Pace {
  const s = (x: number) => Math.round(x / 1000);
  return {
    baseSeconds: s(edit ? ms.changeBaseMs : ms.lookMs),
    perSlideSeconds: s(edit ? ms.changePerSlideMs : ms.perSlideMs),
    low: FIRST_LOW,
    high: FIRST_HIGH,
  };
}

/**
 * About how long a deck of the kind takes for its slides, from recent jobs of the kind that finished made: each job's
 * whole time (its first step's start to done, the save included) against its slides (sizeOf: a new deck's cover and
 * rows; a change's slides written). `perSlideSetting` is the time a slide on its own (s, setting:slides.
 * expect_per_slide_ms). review-1415 M2, so a history of one-slide edits, or one stuck job, never says an hour:
 * - a job whose time a slide is more than 3 times the jobs' median is left out;
 * - a line through the rest gives a base (the reading, planning and look every deck has) and a time a slide; the line
 *   is the median of the slopes between pairs of jobs, and the median base along it (one slow job barely moves it);
 * - jobs all of one size, or a line that does not rise with size: the median whole time is the base at the jobs' size,
 *   and each slide beyond it takes the setting's time;
 * - neither part is below 0, and the time a slide is at most 4 times the setting's.
 * The band is the middle half of what the jobs took against the line (25th to 75th percentile), at least 15% either
 * side. null with fewer than three jobs.
 */
export function paceOf(history: readonly FinishedTiming[], perSlideSetting: number): Pace | null {
  const all = history.flatMap((h) => {
    const start = Date.parse(h.stages[0] ?? "");
    const end = h.finishedAt.getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return [];
    return [{ n: Math.max(1, h.size), s: (end - start) / 1000 }];
  });
  if (all.length < MIN_JOBS) return null;
  const usualPer = median(all.map((j) => j.s / j.n));
  const jobs = all.filter((j) => j.s / j.n <= PACE_OUTLIER * usualPer);
  const setting = Math.max(0, perSlideSetting);
  const slopes: number[] = [];
  for (let a = 0; a < jobs.length; a++)
    for (let b = a + 1; b < jobs.length; b++) {
      const dn = jobs[b]!.n - jobs[a]!.n;
      if (dn !== 0) slopes.push((jobs[b]!.s - jobs[a]!.s) / dn);
    }
  const slope = slopes.length ? median(slopes) : 0;
  let base: number;
  let per: number;
  if (slope > 0) {
    per = Math.min(slope, PACE_PER_SLIDE_CAP * setting);
    base = Math.max(0, median(jobs.map((j) => j.s - per * j.n)));
  } else {
    per = Math.min(setting, PACE_PER_SLIDE_CAP * setting);
    base = Math.max(0, median(jobs.map((j) => j.s)) - per * median(jobs.map((j) => j.n)));
  }
  const ratios = jobs.map((j) => j.s / Math.max(1, base + per * j.n));
  const round2 = (x: number) => Math.round(x * 100) / 100;
  // Within what the offer's schema takes (a broken history never fails the card).
  return {
    baseSeconds: Math.min(36_000, Math.round(base)),
    perSlideSeconds: Math.min(3_600, Math.round(per * 10) / 10),
    low: round2(Math.min(PACE_LOW_MAX, quantile(ratios, 0.25))),
    high: round2(Math.min(10, Math.max(PACE_HIGH_MIN, quantile(ratios, 0.75)))),
  };
}

/** What `runningLine` reads of a job: its format, its steps and how far it has got, its times. */
export type TimedJob = {
  format: FileFormat;
  stepIndex: number;
  createdAt: Date;
  detail: {
    steps: string[];
    answers: Record<string, string>;
    progress?: FileJob["progress"] | null;
    /** What a step with no count is doing now ("tightening the wording"): said after the step. */
    doing?: string | null;
    stages?: string[];
    stageEstimates?: number[];
    /** When the job last moved on (a step, a count, a word of what it is doing, the save): a deck's stall check. */
    movedAt?: string;
    /** The maker is done and the runner is storing the file: a deck's line says "Saving". */
    saving?: boolean;
    /** A new deck's slides as the card agreed them (deckCount: the cover, the rows, a long deck's openers). */
    deckSlides?: number;
    /** A change to a deck: the new slides it adds. */
    editing?: { adds?: number };
  };
};

/**
 * deck-progress (8 Dec): a deck that is still moving is never "taking longer than usual". A deck says so only once it has
 * reported nothing for a real while: no slide written for 4 minutes while it counts slides; no new step or word of
 * what it is doing for 6 minutes (the look's own time, look.ts look_time_ms) on a step with no count; reading or
 * planning, 25% and 20 s past the step's usual time on the medians when that is longer. Before, it was the clock alone: a 14-slide change, timed
 * against one-slide edits, read "Taking longer than usual" while it was saving a finished deck, and was stopped.
 */
const QUIET_COUNTING_S = 240;
const QUIET_STEP_S = 360;

const isDeck = (job: TimedJob): boolean => job.detail.answers.deck === "simpleslides";

/**
 * A deck's step by what it does. A new deck's four steps and a change's five line up: reading, planning, writing, then
 * checking (a new deck's finishing step; a change's figure check and its look at the finished slides).
 */
type DeckPhase = "read" | "plan" | "write" | "check";
const phaseOf = (stepIndex: number): DeckPhase =>
  stepIndex <= 0 ? "read" : stepIndex === 1 ? "plan" : stepIndex === 2 ? "write" : "check";

const parsed = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** What step `index`'s median is multiplied by: the job's slides, or 1 for a step that does not grow with them. */
const slidesAt = (answers: Record<string, string>, index: number): number =>
  scalesWithSlides(answers, index) ? sizeOf(answers) : 1;

/** The step's usual time (s) on the medians, scaled to the job's slides; null without medians. */
function usualStageSeconds(job: TimedJob): number | null {
  const est = job.detail.stageEstimates;
  if (!est?.length) return null;
  const i = Math.min(job.stepIndex, est.length - 1);
  return (est[i]! * slidesAt(job.detail.answers, i)) / 1000;
}

/** A deck that has reported nothing for a real while (QUIET_COUNTING_S, QUIET_STEP_S). */
export function stalled(job: TimedJob, now: Date): boolean {
  const { detail } = job;
  const stages = detail.stages ?? [];
  const moved = Math.max(
    job.createdAt.getTime(),
    parsed(detail.movedAt),
    parsed(stages[Math.min(job.stepIndex, stages.length - 1)])
  );
  const quiet = (now.getTime() - moved) / 1000;
  if (detail.saving) return quiet > QUIET_COUNTING_S;
  if (phaseOf(job.stepIndex) === "write" && detail.progress) return quiet > QUIET_COUNTING_S;
  // Checking is held to its own time whatever the deck's size (make.ts finishDeadline: look_time_ms), and says what it
  // is doing as it goes: never stretched by medians scaled to the slides (review: 17 min for a stuck 40-slide deck).
  const usual = phaseOf(job.stepIndex) === "check" ? null : usualStageSeconds(job);
  const limit =
    usual === null ? QUIET_STEP_S : Math.max(QUIET_STEP_S, usual * OVER_FACTOR + OVER_GRACE_S);
  return quiet > limit;
}

/**
 * How long the job usually has left (s), and whether it is past its usual time. From the medians when the job has
 * them: the rest of the stage it is on plus the stages after it, each scaled to its slides (a deck change's writing
 * step alone: scalesWithSlides). Else the whole-job estimate
 * the card had: an HTML deck's own (`expectMs`, from its slides), else the steps it has got through once it is a fair
 * way in, else how long files of its format take.
 */
function usualLeft(job: TimedJob, now: Date): { left: number; over: boolean } {
  const { detail } = job;
  const est = detail.stageEstimates;
  const stages = detail.stages;
  if (est?.length && stages?.length) {
    const i = Math.min(job.stepIndex, est.length - 1);
    const started = Date.parse(stages[Math.min(i, stages.length - 1)]!);
    const inStage = Number.isNaN(started) ? 0 : Math.max(0, (now.getTime() - started) / 1000);
    const stage = (est[i]! * slidesAt(detail.answers, i)) / 1000;
    const later =
      est.slice(i + 1).reduce((a, b, k) => a + b * slidesAt(detail.answers, i + 1 + k), 0) / 1000;
    if (inStage > stage * OVER_FACTOR + OVER_GRACE_S) return { left: later, over: true };
    return { left: Math.max(STAGE_FLOOR_S, stage - inStage) + later, over: false };
  }
  const elapsed = Math.max(0, (now.getTime() - job.createdAt.getTime()) / 1000);
  const expectMs = Number(detail.answers.expectMs);
  if (detail.answers.deck === "simpleslides" && expectMs > 0) {
    const left = expectMs / 1000 - elapsed;
    if (left > 15) return { left, over: false };
    return elapsed > expectMs / 1000 ? { left: 0, over: true } : { left: 30, over: false };
  }
  const steps = Math.max(1, detail.steps.length);
  const p = detail.progress;
  const within = p ? Math.min(1, p.done / p.total) : 0;
  const fraction = Math.min(0.95, (Math.min(job.stepIndex, steps - 1) + within) / steps);
  if (fraction >= 0.2 && elapsed >= 20)
    return { left: Math.max(15, (elapsed * (1 - fraction)) / fraction), over: false };
  const typical = TYPICAL_SECONDS[job.format];
  const left = typical - elapsed;
  if (left > 15) return { left, over: false };
  return elapsed > typical ? { left: 0, over: true } : { left: 30, over: false };
}

/**
 * How long the job has left (s), or null once the card should say it is taking longer than usual. A deck: null only
 * when it has stalled (`stalled`); past its usual time and still moving it has 0 left (the card then names the stage
 * alone, with no time). Any other file: null once past its usual time (usualLeft).
 */
export function secondsLeft(job: TimedJob, now: Date): number | null {
  const usual = usualLeft(job, now);
  if (isDeck(job)) return stalled(job, now) ? null : usual.left;
  return usual.over ? null : usual.left;
}

/**
 * A deck's stage in words, from what its job reports: "Planning 24 slides", "Writing slide 12 of 24", "Checking the
 * slides · improving 3 slides", "Saving". The first step keeps the job's own name ("Reading the sources").
 */
function deckStage(job: TimedJob, words: ReturnType<typeof runningWords>): string {
  const { detail } = job;
  if (detail.saving) return words.deck_save;
  const doing = detail.doing?.trim();
  switch (phaseOf(job.stepIndex)) {
    case "read":
      return (detail.steps[0] ?? "").trim();
    case "plan": {
      if (detail.answers.edit) {
        const adds = detail.editing?.adds ?? 0;
        return adds > 1
          ? fill(words.deck_plan_new, { n: String(adds) })
          : adds === 1
            ? words.deck_plan_new_one
            : words.deck_plan_change;
      }
      return fill(words.deck_plan, {
        n: String(detail.deckSlides ?? sizeOf(detail.answers)),
      });
    }
    case "write": {
      const p = detail.progress;
      if (!p) return words.deck_write_start;
      // A change writes all its slides at once (change.ts): how many of them are done, never "slide 1" of them.
      if (detail.answers.edit)
        return fill(p.done > 0 ? words.deck_write_all : words.deck_write_all_start, {
          done: String(p.done),
          total: String(p.total),
        });
      return fill(words.deck_write, {
        n: String(Math.min(p.done + 1, p.total)),
        total: String(p.total),
      });
    }
    case "check":
      return doing ? `${words.deck_check} · ${doing}` : words.deck_check;
  }
}

/**
 * The card's running line, as the server words it (FileJob.running): the stage (a deck's from deckStage; another
 * file's step, with what it is doing), the time left when the line was worked out (null: taking longer than usual),
 * when that was, and the words the card puts the time in. The card counts down from it between reads and never lets
 * the time left rise.
 */
export function runningLine(job: TimedJob, now: Date): NonNullable<FileJob["running"]> {
  const words = runningWords();
  const { steps, progress, doing } = job.detail;
  const step = (steps[job.stepIndex] ?? steps[0] ?? "").trim();
  // A deck counts its slides; another file's count is its maker's rounds, which the analyst has no use for. A step with
  // no count says what it is doing, when its maker says (live 23 Nov: "Finishing the slides" sat for minutes unexplained).
  const stage = isDeck(job)
    ? deckStage(job, words)
    : job.format === "pptx" && progress && step
      ? `${step} · ${fill(words.count, { done: String(progress.done), total: String(progress.total) })}`
      : step && doing?.trim()
        ? `${step} · ${doing.trim()}`
        : step;
  const left = secondsLeft(job, now);
  return {
    stage: stage.slice(0, 160),
    leftSeconds: left === null ? null : Math.round(left),
    at: now.toISOString(),
    words: timeWords(),
  };
}

/**
 * The words a running line puts its time in (copy:jobs.RUNNING_LINE), for a file card and a chat turn alike. A Bench
 * edit is clipped to what the schema takes.
 */
export function timeWords(): RunningWords {
  const words = runningWords();
  return {
    under: words.under.slice(0, 300),
    one: words.one.slice(0, 300),
    many: words.many.slice(0, 300),
    hours: words.hours.slice(0, 300),
    over: words.over.slice(0, 300),
    over_plain: words.over_plain.slice(0, 300),
  };
}
