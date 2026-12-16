/**
 * The working strip's state (LEAD-CONTRACT §8.1): what one run shows above its answer while it works, and the done
 * line after. Pure functions; the chat keeps one `WorkState` on each assistant message (`ChatMessage.work`).
 *
 * Live: ONE line (the chat voice's line for the current round or its "so far" line, else the round's raw fact line,
 * else the Ack, else the run's opening note): the stage the turn is in. Under it a muted counter: the counts, and at
 * most a calm time left from the analyst's recent turns (`run:estimate`), never a time counting up (F1 rule, as the
 * file card). Past the usual time the line reads "Taking longer than usual · <stage>". Done: one muted line from the
 * run's summary. The steps (facts, chronological) open on click.
 * Never in here: model names, tool names, reasoning. None of it is part of the answer's text.
 */
import type { MoeActivitySseEvent, MoeRunSummary, MoeStepKind } from "@/lib/chat-shapes";
import { costText, type RunEstimate, type RunningWords } from "@simplesurface/shared";
import { formatWorked } from "@/lib/run-status-format";
import { fillIn, timeLeftWords } from "@/components/moe/files/card-words";

export interface WorkStep {
  id: string;
  kind: MoeStepKind;
  /** The step's line as the server wrote it (its number is already in it; `count` is never printed again). */
  text: string;
  /** False on narration (the opening note, a so-far line): it can be the live line but is never listed. */
  fact?: boolean;
}

/** The turn's expected end, from `run:estimate`: only ever earlier at each estimate, never later. */
export interface WorkEstimate {
  /** When the turn is expected to be done (ms, server clock as the file card reads it). */
  doneAt: number;
  /** From when the turn is past its usual time: the line then says "Taking longer than usual · <stage>". */
  overAt: number;
  words: RunningWords;
}

export interface WorkState {
  /** When the run was sent (client clock): how long it worked, if the summary never says. Never shown counting. */
  startedAt: number;
  /** The time left, when recent turns gave one (`run:estimate`); absent: the strip shows no time at all. */
  estimate?: WorkEstimate;
  /** Every step in the order it arrived. Round steps make the live line; the others are the facts. */
  steps: WorkStep[];
  /** The chat voice's line for a round step, by step id. */
  phrased: Record<string, string>;
  /** Distinct sources so far (the server's running count). */
  sources: number;
  /** The run is over or its answer arrived: the strip shows the done line. */
  folded: boolean;
  /** Folded in front of the analyst: the done line keeps the live strip's height, so the answer does not jump. */
  heldHeight: boolean;
  /** How long it worked, measured when it folded (used until the summary says). */
  workedMs: number | null;
  /** The run's own summary (`run:summary`, or saved with the message). */
  summary: MoeRunSummary | null;
}

/** Kinds whose step is the strip's one live line. A `check` is the last one before the answer. */
const HEADLINE: ReadonlySet<MoeStepKind> = new Set<MoeStepKind>(["round", "check", "note"]);

/** A run that has just been sent. */
export function startWork(now: number): WorkState {
  return {
    startedAt: now,
    steps: [],
    phrased: {},
    sources: 0,
    folded: false,
    heldHeight: false,
    workedMs: null,
    summary: null,
  };
}

/** A saved answer: its done line, from the summary saved with it. */
export function workFromSummary(summary: MoeRunSummary): WorkState {
  return {
    ...startWork(0),
    folded: true,
    workedMs: summary.elapsedMs,
    summary,
  };
}

/** Takes one `activity` frame. The terminal "Done" frame is not a step. A repeated step id replaces its text. */
export function applyActivity(work: WorkState, frame: MoeActivitySseEvent): WorkState {
  const sources = Math.max(work.sources, frame.sourcesSoFar || 0);
  const text = frame.label.trim();
  if (frame.action === "complete" || !text) return { ...work, sources };
  const kind = frame.kind;
  const id = frame.stepId || `a${work.steps.length + 1}`;
  const at = work.steps.findIndex((s) => s.id === id);
  const step: WorkStep = { id, kind, text, ...(frame.fact === false ? { fact: false } : {}) };
  const steps = at >= 0 ? work.steps.map((s, i) => (i === at ? step : s)) : [...work.steps, step];
  return { ...work, steps, sources };
}

/** The chat voice's line for a round step: it replaces that step's raw line. */
export function applyPhrased(work: WorkState, stepId: string, text: string): WorkState {
  const clean = text.trim();
  if (!clean) return work;
  return { ...work, phrased: { ...work.phrased, [stepId]: clean } };
}

/**
 * Takes a `run:estimate`. Each estimate may bring the end earlier or leave it, never push it later, so the time left
 * only goes down; once past the usual time it stays past (as a file card's line did before deck-progress, 8 Dec).
 */
export function applyEstimate(work: WorkState, e: RunEstimate): WorkState {
  const at = Date.parse(e.at);
  if (Number.isNaN(at)) return work;
  const overAt = at + e.overSeconds * 1000;
  const doneAt = e.leftSeconds === null ? at : Math.min(at + e.leftSeconds * 1000, overAt);
  const prev = work.estimate;
  return {
    ...work,
    estimate: {
      doneAt: prev ? Math.min(prev.doneAt, doneAt) : doneAt,
      overAt: prev ? Math.min(prev.overAt, overAt) : overAt,
      words: e.words,
    },
  };
}

/** Past the turn's usual time (only with an estimate: without recent turns to go on, no turn is "longer than usual"). */
function isOver(work: WorkState, now: number): boolean {
  return !!work.estimate && now >= work.estimate.overAt;
}

export function applySummary(work: WorkState, summary: MoeRunSummary): WorkState {
  return { ...work, summary, workedMs: summary.elapsedMs };
}

/**
 * The answer arrived, or the run ended without one: the strip becomes the done line. `held` keeps the live strip's
 * height (the run was watched live). Idempotent.
 */
export function foldWork(work: WorkState, now: number, held = true): WorkState {
  if (work.folded) return work;
  return {
    ...work,
    folded: true,
    heldHeight: held,
    workedMs: work.summary?.elapsedMs ?? Math.max(0, now - work.startedAt),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const countKind = (work: WorkState, kind: MoeStepKind) =>
  work.steps.filter((s) => s.kind === kind).length;

/**
 * The step whose line is the live line, or null when the Ack (else nothing) is. The run's opening notes ("Starting
 * research", the sizing line) come before any round and before the Ack; they never take the Ack's place (contract
 * §8.1: Sent shows the Ack); they stay in the steps. "Reconnecting", and a note once a round has landed (the chat
 * voice's "so far" line among them), still show.
 */
function liveStep(work: WorkState, ack?: string): WorkStep | null {
  const said = ack?.trim();
  const started = work.steps.some((s) => s.kind === "round" || s.kind === "check");
  for (let i = work.steps.length - 1; i >= 0; i -= 1) {
    const s = work.steps[i]!;
    if (!HEADLINE.has(s.kind)) continue;
    if (s.kind === "note" && said && !started && s.id !== "reconnecting") return null;
    return s;
  }
  return null;
}

/**
 * The live line: the stage the turn is in, the current step's line (the voice's phrasing of a round first); else the
 * Ack; else nothing (no placeholder words, M-4). Past the usual time: "Taking longer than usual · <stage>" (the Bench's
 * `over`), or with no stage yet the Bench's `over_plain` line as it stands, never a time counting up. The stage is Moe's
 * own words, kept exactly as written: code only puts the Bench's words before them, and never edits either.
 */
export function liveLine(work: WorkState, ack?: string, now?: number): string {
  const s = liveStep(work, ack);
  const stage = s ? (work.phrased[s.id] ?? s.text) : ack?.trim() || "";
  if (now === undefined || !isOver(work, now)) return stage;
  const words = work.estimate!.words;
  // No stage yet (no Ack, no step): the Bench's own line for that (over_plain), never `over` with its stage cut out.
  return stage ? fillIn(words.over, { stage }) : words.over_plain;
}

/**
 * True while the live line is the chat voice's "so far" line (a note step `so<n>`: what Moe has found, what it is doing
 * now), which may take two lines.
 */
export function liveIsSofar(work: WorkState, ack?: string): boolean {
  return /^so\d+$/.test(liveStep(work, ack)?.id ?? "");
}

/**
 * The muted counter under the live line: "12 sources · 3 pages read · about 2 min left". The time is there only when
 * recent turns gave one; it counts down and never up. At its expected end it holds "under a minute left" until the turn
 * is past its usual time, when the live line says so and the counter drops the time. Empty when there is nothing to
 * count and no time.
 */
export function counterLine(work: WorkState, now: number): string {
  const parts: string[] = [];
  if (work.sources > 0) parts.push(plural(work.sources, "source", "sources"));
  const reads = countKind(work, "read");
  if (reads > 0) parts.push(`${plural(reads, "page", "pages")} read`);
  const e = work.estimate;
  if (e && now < e.overAt) {
    const left = (e.doneAt - now) / 1000;
    parts.push(left > 0 ? timeLeftWords(left, e.words) : e.words.under);
  }
  return parts.join(" · ");
}

/** The done line: "Worked 37s · 10 searches, 4 pages · 13¢" (unmetered: "… · 13¢ · not charged"). */
export function doneLine(work: WorkState): string {
  const s = work.summary;
  const searches = s ? s.searches : countKind(work, "search");
  const reads = s ? s.reads : countKind(work, "read");
  const counts = [
    searches > 0 ? plural(searches, "search", "searches") : null,
    reads > 0 ? plural(reads, "page", "pages") : null,
  ].filter(Boolean);
  const elapsed = s?.elapsedMs ?? work.workedMs ?? 0;
  // A turn that never started (no step, under a second) has no duration. "Worked 0s" sat above "Couldn't connect."
  const started = elapsed >= 1000 || work.steps.length > 0 || searches > 0 || reads > 0;
  if (!started && counts.length === 0 && !(s && s.priceUsd > 0)) return "";
  const parts = started ? [`Worked ${formatWorked(elapsed)}`] : [];
  if (counts.length > 0) parts.push(counts.join(", "));
  if (s && s.priceUsd > 0) parts.push(costText(s.priceUsd, s.charged));
  return parts.join(" · ");
}

/** One line of the step list. */
export interface ListedStep {
  kind: MoeStepKind;
  text: string;
}

/**
 * A search step reads "Searched <what was typed> · 12 results". The words typed into a search are Moe's working, not
 * the analyst's: the step reads "Searched the web · 12 results" whatever reached the strip.
 */
export function plainSearchLine(text: string): string {
  const raw = /^Search(?:ed|ing)\s+(?!the web\b)(.+?)(?:\s·\s(\d[\d,]*\s+results?))?\s*$/i.exec(
    text.trim()
  );
  if (!raw) return text;
  return raw[2] ? `Searched the web · ${raw[2]}` : "Searched the web";
}

/**
 * The step list: facts in order, one line each. The server marks narration (the opening note, a so-far line) with
 * `fact: false`; a step without the mark is a fact, which covers summaries saved before it. Round lines are the live
 * line, not facts.
 */
export function listSteps(work: WorkState): ListedStep[] {
  const steps =
    work.summary && work.summary.steps.length > 0
      ? work.summary.steps
      : work.steps.filter((s) => s.kind !== "round");
  return foldEmptySearches(
    steps
      .filter((s) => s.fact !== false)
      .map((s) => ({ kind: s.kind, text: s.kind === "search" ? plainSearchLine(s.text) : s.text }))
  );
}

const EMPTY_SEARCH = /\bno results?$|·\s*0 results?$/i;

/**
 * Searches that found nothing fold, as the saved summary folds them (harness-turn.ts summarySteps), so a strip opened
 * mid-run lists what the saved one will: an empty search is dropped when a later search found results, else one stays.
 */
function foldEmptySearches(steps: ListedStep[]): ListedStep[] {
  const empty = (s: ListedStep) => s.kind === "search" && EMPTY_SEARCH.test(s.text);
  let lastHit = -1;
  steps.forEach((s, i) => {
    if (s.kind === "search" && !empty(s)) lastHit = i;
  });
  let kept = false;
  return steps.filter((s, i) => {
    if (!empty(s)) return true;
    if (i < lastHit || kept) return false;
    kept = true;
    return true;
  });
}
