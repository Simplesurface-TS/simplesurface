"use client";

/**
 * The Bench's turn loop, shared by the content eval and "Run again on your drafts": a cancel control, one Moe turn sent
 * from this tab (`bench: true`, so the live service records it), and the wait on a started file job.
 */

import type { BenchTier, MoeWorkspaceFacts } from "@simplesurface/shared";

import {
  MAKE_FILE_TOOL,
  apiGetFileJob,
  apiStopFileJob,
  offerIdFromToolOutput,
  type FileJob,
} from "@/lib/api-files";
import { runMoe } from "@/lib/moe-run";

import { cancelBenchRun, errorLine, getBenchSteps } from "./bench-api";

export const TURN_TIMEOUT_MS = 4 * 60 * 1000;
export const SETTLE_MS = 2000;
/** After a scripted Stop: how long the stream may take to end. */
const STOP_END_MS = 15_000;
/** A file job gets its own clock: Excel's checking loop alone can take 10 minutes. */
export const FILE_TIMEOUT_MS = 12 * 60 * 1000;
export const FILE_POLL_MS = 3000;
/** Reads of the job that fail in a row before the wait gives up on it. */
const FILE_POLL_FAILURES = 3;

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

/** Cancellation for one set: stops the run in flight and wakes anything waiting. */
export interface EvalControl {
  cancelled: boolean;
  current: { workspaceId: string; runId: string | null; jobId?: string | null } | null;
  stop: (() => void) | null;
  /** Rejects with a CancelledError when cancel() is called. */
  whenCancelled: Promise<never>;
  /** Stops the run and asks the server to cancel it. Resolves to a plain line if the server call failed. */
  cancel: () => Promise<string | null>;
}

export function createEvalControl(): EvalControl {
  let rejectCancelled!: (e: Error) => void;
  const whenCancelled = new Promise<never>((_, reject) => {
    rejectCancelled = reject;
  });
  whenCancelled.catch(() => undefined); // never an unhandled rejection
  const ctl: EvalControl = {
    cancelled: false,
    current: null,
    stop: null,
    whenCancelled,
    cancel: async () => {
      if (ctl.cancelled) return null;
      ctl.cancelled = true;
      ctl.stop?.();
      rejectCancelled(new CancelledError());
      const cur = ctl.current;
      try {
        if (cur?.runId) await cancelBenchRun(cur.workspaceId, cur.runId);
        if (cur?.jobId) await apiStopFileJob(cur.jobId);
      } catch (err) {
        return errorLine(err, "The stop request failed.");
      }
      return null;
    },
  };
  return ctl;
}

export function wait(ms: number, ctl: EvalControl): Promise<void> {
  return Promise.race([new Promise<void>((r) => setTimeout(r, ms)), ctl.whenCancelled]);
}

/**
 * The runner's own clock ran out while the server's record says the turn is still going. The turn is not graded
 * (a half-finished turn would fail checks it never had the chance to meet), and it is not a fail.
 */
export class TurnStillRunningError extends Error {
  constructor(minutes: number) {
    super(`The turn did not finish within ${minutes} minutes.`);
    this.name = "TurnStillRunningError";
  }
}

/**
 * Where a turn's record stands on the server: its `done` row is written last, after any correction round, so only
 * "done" is a finished turn. "none": no rows could be read (tracing off, a record not yet there, or a failed read).
 */
type RecordState = "done" | "running" | "none";

type StepsRead = (runId: string, roundId: string) => Promise<{ done: boolean; steps: unknown[] }>;

const readSteps: StepsRead = (runId, roundId) => getBenchSteps(runId, { roundId });

/** One read of the turn's record from the steps route. A cancel is rethrown; any other failure reads as "none". */
async function readRecordState(
  runId: string,
  roundId: string,
  read: StepsRead = readSteps
): Promise<RecordState> {
  try {
    const res = await read(runId, roundId);
    if (res.done === true) return "done";
    return Array.isArray(res.steps) && res.steps.length > 0 ? "running" : "none";
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    return "none";
  }
}

/**
 * The runner's own waits, in one place (ms), read at each use. A test that drives the runner sets them to 0 and puts
 * them back; nothing else changes them.
 */
export const evalWaits = {
  /** Between reads of a turn's record while its `done` row is awaited. */
  recordPollMs: 3000,
  /** How long a record with no rows at all is waited for before the turn goes to the grader as it is. */
  recordGraceMs: 10_000,
  /** The least a turn that used up its clock is still given for its `done` row. */
  recordFloorMs: 30_000,
  /** Between the reads of the chat for a turn's card. */
  offerRetryMs: 1500,
};

/**
 * Waits for the turn's `done` row: the last row of a turn, written after the answer check's correction round, which
 * runs after the stream reports the run complete. Reads the steps route until `done`, within the turn's own clock
 * (from `startedAt`, and at least `floorMs` from now). Resolves "running" when rows exist but `done` never came, and
 * "none" when there never were any rows (the grader then says why).
 */
export async function waitForRecord(
  ctl: EvalControl,
  o: {
    runId: string;
    roundId: string;
    startedAt: number;
    timeoutMs: number;
    read?: StepsRead;
  }
): Promise<RecordState> {
  const { recordPollMs: pollMs, recordGraceMs: graceMs, recordFloorMs: floorMs } = evalWaits;
  const read = o.read ?? readSteps;
  const began = Date.now();
  const deadline = Math.max(o.startedAt + o.timeoutMs, began + floorMs);
  let seen = false;
  for (;;) {
    const state = await readRecordState(o.runId, o.roundId, (r, q) =>
      Promise.race([read(r, q), ctl.whenCancelled])
    );
    if (state === "done") return "done";
    if (state === "running") seen = true;
    const now = Date.now();
    if (now >= deadline) return seen ? "running" : "none";
    if (!seen && now - began >= graceMs) return "none";
    await wait(Math.min(pollMs, deadline - now), ctl);
  }
}

/** How a turn ended: its run and round, whether the runner stopped it on purpose, and what the stream carried. */
type TurnDone = {
  runId: string;
  roundId: string | null;
  stopped?: boolean;
  /** When the turn was sent: its clock starts here. */
  startedAt: number;
  /** The cards the turn's make_file calls placed, in order, from the stream's own frames. */
  offerIds: string[];
};

/** One turn: resolves when the run completes. Rejects on a stream error, the timeout or cancel. */
export function runTurn(
  ctl: EvalControl,
  args: {
    workspaceId: string;
    prompt: string;
    sessionId?: string;
    timeoutMs: number;
    tier?: BenchTier;
    /** Documents attached to the question (an uploaded fixture). */
    documentIds?: string[];
    /** Press Stop this many ms after the turn starts; the turn then resolves when its stream ends, however it ends. */
    stopAfterMs?: number;
    /** H6: the screen a seeded case sends (the canvas open or closed, the document panel). */
    workspace?: MoeWorkspaceFacts;
  }
): Promise<TurnDone> {
  const turn = new Promise<TurnDone>((resolve, reject) => {
    const startedAt = Date.now();
    const offerIds: string[] = [];
    let runId: string | null = args.sessionId ?? null;
    let roundId: string | null = null;
    let settled = false;
    let stopped = false;
    let stop: (() => void) | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    let endTimer: ReturnType<typeof setTimeout> | null = null;

    const end = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stopTimer) clearTimeout(stopTimer);
      if (endTimer) clearTimeout(endTimer);
      ctl.stop = null;
      // A scripted Stop: however the stream ends after it, the turn is done.
      if (stopped && runId) {
        stop?.();
        resolve({ runId, roundId, stopped: true, startedAt, offerIds });
        return;
      }
      if (err) {
        stop?.();
        reject(err);
      } else {
        resolve({ runId: runId!, roundId, startedAt, offerIds });
      }
    };
    // The runner lives in a browser tab whose timers and stream can stall while the server carries on. Before it
    // calls the turn a timeout it reads the turn's record: a finished turn is graded as any other, one still
    // running is "not graded" (TurnStillRunningError), and only a turn with nothing to read is a plain timeout.
    const minutes = Math.round(args.timeoutMs / 60000);
    const onTimeout = async () => {
      if (settled) return;
      const cur = ctl.current;
      let state: RecordState = "none";
      if (runId && roundId) {
        try {
          state = await readRecordState(runId, roundId, (r, q) =>
            Promise.race([readSteps(r, q), ctl.whenCancelled])
          );
        } catch {
          return; // cancelled: the race below already rejected the turn
        }
      }
      if (settled) return;
      if (state === "done") {
        stop?.();
        end();
        return;
      }
      if (cur?.runId) void cancelBenchRun(cur.workspaceId, cur.runId).catch(() => undefined);
      end(
        state === "running"
          ? new TurnStillRunningError(minutes)
          : new Error(`The turn did not finish within ${minutes} minutes.`)
      );
    };
    const timer = setTimeout(() => void onTimeout(), args.timeoutMs);

    if (args.stopAfterMs !== undefined)
      stopTimer = setTimeout(() => {
        stopped = true;
        if (runId) void cancelBenchRun(args.workspaceId, runId).catch(() => undefined);
        // The stream should end on its own once the server stops the run; if it does not, close it here.
        endTimer = setTimeout(() => end(), STOP_END_MS);
      }, args.stopAfterMs);

    stop = runMoe({
      workspaceId: args.workspaceId,
      prompt: args.prompt,
      ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      ...(args.tier ? { tier: args.tier } : {}),
      ...(args.documentIds?.length ? { documentIds: args.documentIds } : {}),
      ...(args.workspace ? { workspace: args.workspace } : {}),
      // A bench turn says so: the live service writes the turn record only for such a request.
      bench: true,
      onRunStarted: (id) => {
        runId = id;
        // Stop was due before the run had an id: send it now.
        if (stopped) void cancelBenchRun(args.workspaceId, id).catch(() => undefined);
        if (ctl.current) ctl.current.runId = id;
      },
      onFrame: (frame) => {
        if (roundId === null && typeof frame.roundId === "string" && frame.roundId) {
          roundId = frame.roundId;
        }
        // The card a make_file call placed arrives on the stream; the saved message can be read too early to hold it.
        if (frame.type === "tool_call:completed" && frame.name === MAKE_FILE_TOOL) {
          const id = offerIdFromToolOutput(frame.output);
          if (id) offerIds.push(id);
        }
      },
      onRunCompleted: (summary) => {
        if (summary.runId) runId = summary.runId;
        end();
      },
      onError: (message) => end(new Error(message)),
      onInterrupted: () => end(new Error("The connection dropped before the run finished.")),
      onRunEnded: () => end(new Error("The stream was lost before the run finished.")),
    });
    ctl.stop = stop;
    if (ctl.cancelled) end(new CancelledError());
  });
  return Promise.race([turn, ctl.whenCancelled]);
}

/** "Drawing charts · 2 of 5": where a running job is, for the progress row. */
export function jobStep(job: {
  steps: string[];
  stepIndex: number;
  progress?: { done: number; total: number; label?: string };
}) {
  const step = job.steps[job.stepIndex] ?? "";
  return job.progress ? `${step} · ${job.progress.done} of ${job.progress.total}` : step;
}

type JobWait = { job: FileJob } | { timedOut: true } | { error: unknown };

/**
 * Reads a started job until it leaves "running". `onJob` sees each running read; a cancel throws out of `sleep` or
 * `read`; a clock that runs out or reads that keep failing come back as a result, and the caller stops the job.
 */
export async function waitForJob(
  start: FileJob,
  o: {
    pollMs: number;
    timeoutMs: number;
    sleep: (ms: number) => Promise<void>;
    read?: (jobId: string) => Promise<FileJob>;
    onJob?: (job: FileJob) => void;
    stopped?: () => boolean;
  }
): Promise<JobWait> {
  const read = o.read ?? apiGetFileJob;
  const deadline = Date.now() + o.timeoutMs;
  let job = start;
  let failures = 0;
  while (job.status === "running") {
    if (Date.now() >= deadline) return { timedOut: true };
    o.onJob?.(job);
    await o.sleep(o.pollMs);
    if (o.stopped?.()) return { job };
    try {
      job = await read(job.id);
      failures = 0;
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      if (++failures >= FILE_POLL_FAILURES) return { error: err };
    }
  }
  return { job };
}
