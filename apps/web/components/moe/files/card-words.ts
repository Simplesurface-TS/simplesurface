/**
 * The file card's words (CEO, 22 Oct: the card is facts and actions, which code owns exactly).
 *
 * Running: the stage, then the time left ("Building the slides · 3 of 6 · about 2 min left"). Done: the file's name, "8 agreed · 5 made" only when the
 * count made differs from the ask, what it cost ("38¢", "38¢ · not charged"), and Download. The job's `resultLine`
 * and `flags` are the bench's, never the card's: what is worth saying about the file, Moe says in its own reply.
 * Pure, so it is unit-tested without a screen.
 */
import { costText, type FileFormat, type FileJob, type FileOffer } from "@simplesurface/shared";
import { formatUsd } from "@/lib/money-format";

/** What the running line calls the file: "Building the XLSX sheet". */
const BUILDING: Record<FileFormat, string> = {
  pptx: "the slides",
  docx: "the DOCX file",
  xlsx: "the XLSX sheet",
};

/** The file in a sentence ("the XLSX sheet"). */
function buildingThing(format: FileFormat): string {
  return BUILDING[format];
}

type RunningWords = NonNullable<FileJob["running"]>["words"];

/** `{{name}}` filled from `vars` (a word the template does not hold is left as it is). */
export const fillIn = (template: string, vars: Record<string, string>): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => vars[k] ?? all);

/** "under a minute left", "about a minute left", "about 4 min left": the job's words (copy:jobs.RUNNING_LINE). */
export function timeLeftWords(seconds: number, words: RunningWords): string {
  if (seconds < 45) return words.under;
  if (seconds < 90) return words.one;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return fillIn(words.many, { n: String(minutes) });
  return words.hours;
}

/** "2", "2 and 7", "2, 5 and 7" */
function listWords(ns: readonly number[]): string {
  const s = ns.map(String);
  if (s.length <= 1) return s.join("");
  return `${s.slice(0, -1).join(", ")} and ${s.at(-1)}`;
}

/** What a change to slides changes: "slides 2 and 7", "slide 2", "the title". */
export function changingWords(e: { slides: number[]; title: boolean; adds?: number }): string {
  if (e.adds) return "this deck";
  if (!e.slides.length) return "the title";
  return `${e.slides.length === 1 ? "slide" : "slides"} ${listWords(e.slides)}`;
}

/**
 * The moment the running line expects the file to be done (ms), or "over" once the server says it is taking longer than
 * usual (`leftSeconds: null`). The server works the time left out at each read (FileJob.running, from the medians of
 * recent files of its kind); each read may only bring the moment earlier or leave it, never push it later, so the time
 * shown only goes down. A file that is not a deck is "over" on its usual time, and once over it stays over: the line
 * never counts up. deck-progress (8 Dec): a deck is "over" only while the server says it has stalled, never on the
 * card's own countdown, and a deck that moves on again leaves it. A deck's stall keeps the time left it showed before
 * (`{ over, leftBefore }`, s), and once it moves on its time left is never more than that (review-1415 m4). `previous`
 * is what the last read settled on, absent at the first.
 */
export type DoneAt = number | "over" | { over: true; leftBefore: number };
export function expectedDoneAt(
  job: Pick<FileJob, "running" | "deck">,
  previous?: DoneAt
): DoneAt | undefined {
  if (previous === "over" && job.deck !== "simpleslides") return "over";
  const r = job.running;
  if (!r) return previous;
  const at = Date.parse(r.at);
  if (r.leftSeconds === null) {
    if (typeof previous === "object") return previous;
    // A deck that stalls keeps the time it showed; another file, and a deck with none yet, are plainly over.
    return job.deck === "simpleslides" && typeof previous === "number" && !Number.isNaN(at)
      ? { over: true, leftBefore: Math.max(0, (previous - at) / 1000) }
      : "over";
  }
  if (Number.isNaN(at)) return previous;
  const estimate = at + r.leftSeconds * 1000;
  if (typeof previous === "object") return Math.min(at + previous.leftBefore * 1000, estimate);
  return typeof previous === "number" ? Math.min(previous, estimate) : estimate;
}

/** "Taking longer than usual · building the slides": the stage reads on after the words. */
const lowerFirst = (s: string): string => (s ? s[0]!.toLowerCase() + s.slice(1) : s);

/**
 * The running line, the stage first: "Writing slide 12 of 24 · about 2 min left", "Reading the simpledoc · under a
 * minute left". A deck's stage is the server's, a change's too ("Planning 14 new slides"); a change to a file that is
 * not a deck: "Changing slides 2 and 7 · …". A deck past the time it expected but still moving: the stage alone, no
 * time; stalled (the server's null): "Taking longer than usual · writing slide 12 of 24". Another file past its
 * usual time: "Taking longer than usual · …". Never a time counting up. A job read with no running line (an older
 * server) names its step alone.
 */
export function buildingLine(
  job: Pick<FileJob, "format" | "steps" | "stepIndex" | "editing" | "running" | "deck">,
  nowMs: number,
  doneAt: DoneAt | undefined = expectedDoneAt(job)
): string {
  const r = job.running;
  const stage =
    job.editing && !(job.deck === "simpleslides" && r?.stage.trim())
      ? `Changing ${changingWords(job.editing)}`
      : r?.stage.trim() ||
        job.steps[job.stepIndex]?.trim() ||
        `Building ${buildingThing(job.format)}`;
  if (!r || doneAt === undefined) return stage;
  if (typeof doneAt !== "number") return fillIn(r.words.over, { stage: lowerFirst(stage) });
  const leftSeconds = (doneAt - nowMs) / 1000;
  if (leftSeconds > 0) return `${stage} · ${timeLeftWords(leftSeconds, r.words)}`;
  // A deck past its time but still moving names its stage alone; another file is past its usual time.
  return job.deck === "simpleslides" ? stage : fillIn(r.words.over, { stage: lowerFirst(stage) });
}

/* ───────────────────────── The done card's words ───────────────────────── */

/**
 * What the card says about money, once the file has ended (done, stopped or failed; never while it runs, when the
 * amount would only grow): what the build cost at our prices, the chat line's words. "38¢" on a metered account (what
 * was charged), "38¢ · not charged" on an unmetered one. A charge that could not be written still names the amount
 * (cost plus the margin): the work was metered, so the card does not go quiet. A job that cost nothing says nothing;
 * one that ended before its cost was kept says what it charged.
 */
export function costNotice(
  job: Pick<
    FileJob,
    "status" | "chargedUsd" | "costUsd" | "charged" | "settlementFailed" | "owedUsd"
  >
): { kind: "cost"; text: string } | { kind: "unrecorded"; usd: number } | null {
  if (job.status === "running") return null;
  if (job.settlementFailed && typeof job.owedUsd === "number" && job.owedUsd > 0)
    return { kind: "unrecorded", usd: job.owedUsd };
  const usd = typeof job.costUsd === "number" ? job.costUsd : job.chargedUsd;
  if (!(usd > 0)) return null;
  return {
    kind: "cost",
    text: costText(usd, job.charged !== false),
  };
}

/**
 * The stopped card (deck-progress, 8 Dec: "The slides stopped before they finished · $1.53 · not charged" never said who
 * stopped it, and put a price on work nobody paid for). A job ends "stopped" only from Stop; a cost limit or a restart
 * ends it failed. Work that was not charged has no price on it; work that was charged says what.
 */
export const STOPPED_WORDS = {
  line: "You stopped it.",
  nothing: "You stopped it. Nothing was charged.",
  charged: "You stopped it. {{usd}} was charged.",
} as const;

export function stoppedText(
  job: Pick<
    FileJob,
    "status" | "chargedUsd" | "costUsd" | "charged" | "settlementFailed" | "owedUsd"
  >
): string {
  const notice = costNotice({ ...job, status: "stopped" });
  if (notice?.kind === "unrecorded")
    return `${STOPPED_WORDS.line} The charge didn't save. It cost ${formatUsd(notice.usd)}.`;
  // A charge that could not be written, with no amount to name, is not "nothing was charged".
  if (!notice) return job.settlementFailed ? STOPPED_WORDS.line : STOPPED_WORDS.nothing;
  if (job.charged === false) return STOPPED_WORDS.nothing;
  const usd = typeof job.costUsd === "number" ? job.costUsd : job.chargedUsd;
  return fillIn(STOPPED_WORDS.charged, { usd: formatUsd(usd) });
}

/**
 * The Why line. A failure is not a Stop, even when the stored note was written with the stop sentence; a simpleslides
 * deck's Stop says who stopped it ("You stopped it while saving the file."). Any other file's Stop keeps its note.
 */
export function endedWhy(status: string, note: string | null, deck = false): string | null {
  if (!note) return null;
  if (note.startsWith("Stopped while ")) {
    const rest = note.slice("Stopped while ".length);
    if (status === "failed") return `It failed while ${rest}`;
    if (status === "stopped" && deck) return `You stopped it while ${rest}`;
  }
  return note;
}

/**
 * "older than the simpledoc", beside the name, when the simpledoc was edited after the file was made from it: the file
 * does not have that edit, and the analyst must know before sharing it. Nothing otherwise.
 */
export function staleLine(job: Pick<FileJob, "reportChangedSince">): string | null {
  return job.reportChangedSince ? "older than the simpledoc" : null;
}

/** "8 agreed · 5 made", beside a deck's name, only when the count made differs from the count asked. */
export function countsLine(job: Pick<FileJob, "counts">): string | null {
  const c = job.counts;
  if (!c || c.asked === c.made) return null;
  return `${c.asked} agreed · ${c.made} made`;
}

/**
 * The cap line over Make (live 23 Nov: a deck started with no price said): "Up to $3.00 for 11 slides, the cover
 * included, plus a Sources page. …". The count is the card's (the cover and a slide a row), the one the build's
 * counter reads; a new deck's Sources page is code's, on top of it, and said here before Make.
 */
export function capLine(signOff: { capUsd: number; slides: number }, deck: boolean): string {
  const what = deck
    ? `${signOff.slides} slides, the cover included, plus a Sources page`
    : `${signOff.slides} slides`;
  return `Up to ${formatUsd(signOff.capUsd)} for ${what}. You're charged what it costs, never more than this.`;
}

/** What a deck card's time line is for: a new deck's slides (the cover included), or a change's new and changed slides. */
export type PaceFor = { slides: number } | { adds: number; changed: number };

const slidesWord = (n: number, what = "slide") => `${n} ${n === 1 ? what : `${what}s`}`;

/**
 * deck-progress (8 Dec): about how long the deck takes, said before Start, from the offer's pace (the server's line
 * through recent decks of the kind): "About 6-8 minutes for 24 slides.", "About 6-8 minutes for 14 new slides.",
 * "About 2-3 minutes to change 2 slides." A range in whole minutes, never one exact figure. Nothing to write (a change
 * that only removes or moves slides, or retitles the deck): no line.
 */
export function paceLine(pace: NonNullable<FileOffer["pace"]>, of: PaceFor): string | null {
  const n = "slides" in of ? of.slides : of.adds + of.changed;
  if (!(n > 0)) return null;
  const seconds = pace.baseSeconds + pace.perSlideSeconds * n;
  const lo = Math.max(1, Math.round((seconds * pace.low) / 60));
  const hi = Math.max(lo + 1, Math.round((seconds * pace.high) / 60));
  const what =
    "slides" in of
      ? `for ${slidesWord(of.slides)}`
      : of.adds && of.changed
        ? `for ${of.adds} new and ${slidesWord(of.changed, "changed slide")}`
        : of.adds
          ? `for ${slidesWord(of.adds, "new slide")}`
          : `to change ${slidesWord(of.changed)}`;
  return `About ${lo}-${hi} minutes ${what}.`;
}

/**
 * Deck latency PR 2 (setting:slides.early_open): a deck that is written and open while its editing and review finish
 * behind it. The card stays quiet: one line, Open live, Stop as while it runs (a Stop keeps the deck as written).
 */
export const POLISHING_WORDS = {
  line: "Written. Polishing the slides",
  open: "Open",
} as const;
