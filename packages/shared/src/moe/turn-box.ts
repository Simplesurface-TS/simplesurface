/**
 * The live turn box (H6, 30 Oct): what one turn read and what it did, kept for every turn (live included) so any turn
 * can be diagnosed and replayed from Check a run. One `moe_run_steps` row per turn (seq 0, kind `note`, label
 * "turn box"): the content version the turn ran on, a snapshot of the situation as Moe read it (the rendered texts with
 * each filled placeholder marked, and the structured record minus file contents), and the turn's final ledger. Same
 * 90-day reap as the turn record. Written by apps/api moe-next/turn-box.ts; read by GET
 * /admin/moe/bench/runs/:runId/turns/:roundId/box.
 */
import type { LedgerEntry, LedgerPass } from "./ledger.js";
import type { ReceiptLine } from "./receipt.js";
import type { TraceStep } from "./bench.js";

/** The box row's label and seq: seq 0 is never a turn record row (those start at 1). */
export const TURN_BOX_LABEL = "turn box";
export const TURN_BOX_SEQ = 0;
/** The most one box holds, as JSON. Past it, the heaviest parts are cut and the box says which (`cut`). */
export const TURN_BOX_MAX_BYTES = 96 * 1024;

/**
 * One filled placeholder in a rendered text: where it sits (offsets in `text`), its name, the content key whose words
 * hold it, and where the value came from. `exact`: code knows the placeholder put it there (MOE_REACH's lists); false:
 * the value was found in the text by matching a fact of the situation (a file name in the briefing).
 */
export type TurnBoxFill = {
  start: number;
  end: number;
  name: string;
  key: string;
  source: string;
  exact: boolean;
};

/** A text Moe read, as sent: MOE_REACH filled, the workspace briefing, its pictures block. */
export type TurnBoxText = {
  id: "reach" | "briefing" | "images";
  /** The content key the text's words come from. */
  key: string;
  text: string;
  fills: TurnBoxFill[];
};

/** An earlier turn of the chat, as this turn's history held it. */
export type TurnBoxEarlier = {
  turn: number;
  ask: string;
  ended: "answered" | "stopped" | "failed";
  did: LedgerEntry[];
};

/** The structured situation (moe-next/situation.ts MoeSituation), minus file contents and the static parity rows. */
export type TurnBoxSituation = {
  self: { agent: string; tier: string; model: string; depth: string };
  workspace: { id: string; chatAnswers: number };
  screen: {
    canvasOpen: boolean | null;
    docPanelOpen: boolean;
    activeDocumentId: string | null;
    openTabs: number;
    selection: { canvasBlocks: string[]; passages: number };
  };
  inventory: {
    files: { documentId: string; name: string; format: string; readByMoe: boolean }[];
    simpledoc: { documentId: string; title: string; parts: string[]; words: number } | null;
    filesMade: { kind: string; title: string; status: string }[];
    openOffers: { kind: string; title: string }[];
    /** The canvas as read at the turn's start: whole blocks (an eval seeds them), and the board text Moe read. */
    canvas: { blocks: Record<string, unknown>[]; board: string };
    images: { id: string; alt: string; onCanvas: boolean; turn: number }[];
  };
  reach: { offered: string[]; absent: { tool: string; why: string }[] };
  history: { turnsKept: number; earlier: TurnBoxEarlier[] };
  turn: { pass: LedgerPass };
  limits: { rounds: number; searches: number; reads: number; minutes: number } | null;
  /**
   * K8: the room, in a workspace of two or more people only: `people` (names, roles, who asked), `authors` (whose each
   * canvas block is) and `leases` (what is checked out, by whom, until when). Absent in a workspace of one.
   */
  extensions?: Record<string, unknown>;
};

export type TurnBox = {
  v: 1;
  /** The content the turn ran on (the gate row's record). */
  content: { version: number; draft: boolean; keys?: string[] };
  ask: string;
  /** Null: the turn ended before its situation was read (refused at the gate, failed early). */
  knew: { texts: TurnBoxText[]; situation: TurnBoxSituation } | null;
  did: { ended: "answered" | "stopped" | "failed"; entries: LedgerEntry[]; receipt: ReceiptLine[] };
  /** What was cut to fit TURN_BOX_MAX_BYTES ("canvas blocks", "board"…); absent when nothing was. */
  cut?: string[];
};

/** A warning on a ledger row: Moe's prose and the ledger disagree (never changes the answer). */
export type ClaimMismatch = {
  /** The ledger row it concerns; null when the prose claims something no row holds. */
  seq: number | null;
  /** "claims_done": the prose says it was done, the ledger does not hold it done. "denies_done": the reverse. */
  kind: "claims_done" | "denies_done";
  /** The sentence of the answer it comes from. */
  quote: string;
};

/** GET …/turns/:roundId/box. */
export type BenchTurnBoxResponse = {
  runId: string;
  roundId: string;
  /** Null: the turn ran before boxes were kept (What Moe knew is empty; What Moe did reads the answer). */
  box: TurnBox | null;
  /** What Moe did: the ledger as saved on the answer (or the box's), the receipt and the warnings. */
  did: {
    ended: "answered" | "stopped" | "failed" | null;
    entries: LedgerEntry[];
    receipt: ReceiptLine[];
    mismatches: ClaimMismatch[];
  };
};

/** One turn of a chat that kept a box (GET /admin/moe/bench/chats/:chatId/boxes): the turn picker's row. */
export type BenchBoxTurn = {
  roundId: string;
  workspaceId: string;
  ask: string;
  startedAt: string;
  ms: number;
  ended: "answered" | "stopped" | "failed" | null;
};

/** GET /admin/moe/bench/chats/:chatId/boxes: the chat's turns with a box, oldest first. */
export type BenchBoxTurnsResponse = { chatId: string; turns: BenchBoxTurn[] };

/** POST …/turns/:roundId/eval-draft. */
export type BenchEvalDraftResponse = { key: string; setId: string; caseId: string };

/* ───────────────────────── views ───────────────────────── */

/** A text cut at its fills: plain runs and filled runs, in order. Fills that overlap an earlier one are dropped. */
export function segmentsOf(
  text: string,
  fills: readonly TurnBoxFill[]
): { text: string; fill?: TurnBoxFill }[] {
  const out: { text: string; fill?: TurnBoxFill }[] = [];
  let at = 0;
  for (const f of [...fills].sort((a, b) => a.start - b.start)) {
    if (f.start < at || f.end <= f.start || f.end > text.length) continue;
    if (f.start > at) out.push({ text: text.slice(at, f.start) });
    out.push({ text: text.slice(f.start, f.end), fill: f });
    at = f.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** A pause between steps worth showing. */
export const STEP_GAP_MS = 10_000;

export type TimelineRow =
  | {
      type: "step";
      step: TraceStep;
      /** Ms from the turn's first step to this one's start. */
      offsetMs: number;
      ms: number;
      /** A host the model call gave up on (R1): the call moved on to the next host. */
      hostFailed: { why: number | string | null } | null;
    }
  | { type: "gap"; offsetMs: number; ms: number };

const hostFailedOf = (s: TraceStep): { why: number | string | null } | null => {
  const o = s.output as { hostFailed?: { why?: unknown } } | null;
  if (!o || typeof o !== "object" || !o.hostFailed) return null;
  const why = o.hostFailed.why;
  return { why: typeof why === "number" || typeof why === "string" ? why : null };
};

/**
 * A turn's steps as a timeline: by start time, each with its offset from the turn's first step, its duration and any
 * failed host attempt; a stretch of more than STEP_GAP_MS where no step was running is its own gap row. The final
 * `done` row spans the turn, so it is left out of the gaps' reckoning and shown last.
 */
export function stepsTimeline(steps: readonly TraceStep[]): TimelineRow[] {
  const at = (s: TraceStep) => Date.parse(s.startedAt);
  const timed = steps.filter((s) => Number.isFinite(at(s)) && at(s) > 0);
  const body = timed
    .filter((s) => s.kind !== "done")
    .sort((a, b) => at(a) - at(b) || a.seq - b.seq);
  const done = timed.filter((s) => s.kind === "done");
  const t0 = Math.min(...[...body, ...done].map(at));
  const rows: TimelineRow[] = [];
  let busyUntil = Number.NaN;
  for (const s of body) {
    const start = at(s);
    if (Number.isFinite(busyUntil) && start - busyUntil > STEP_GAP_MS)
      rows.push({ type: "gap", offsetMs: busyUntil - t0, ms: start - busyUntil });
    rows.push({
      type: "step",
      step: s,
      offsetMs: start - t0,
      ms: s.ms,
      hostFailed: hostFailedOf(s),
    });
    const end = start + Math.max(0, s.ms);
    busyUntil = Number.isFinite(busyUntil) ? Math.max(busyUntil, end) : end;
  }
  for (const s of done)
    rows.push({ type: "step", step: s, offsetMs: at(s) - t0, ms: s.ms, hostFailed: null });
  return rows;
}
