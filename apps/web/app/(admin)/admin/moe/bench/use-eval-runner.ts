"use client";

/**
 * The eval runner. It runs from this page, one case after another:
 *
 *   batchId = a fresh uuid
 *   per case:  POST /workspaces "bench <setId> <n>" (on drafts: the workspace runs on the admin's drafts)
 *   per turn:  [attach: upload the fixture, send it with the question],
 *              runMoe (same sessionId after turn 1, `tier` when one is picked), wait for the run to
 *              complete (an error or 4 minutes rejects; `stopAfterMs`: press Stop then, as the analyst would),
 *              [startFile: start the turn's offered file (startOffer "latest": the newest card of the chat), wait for
 *               the job; the grade request names the job it started],
 *              settle 2 s, POST /admin/moe/bench/grade (a turn with no expectations is not graded)
 *
 * The stream says a turn is complete before its record is: the answer check's correction round runs after, and the
 * `done` row is written last. So after the stream ends the runner reads the steps route until `done` (within the turn's
 * 4 minutes) before it starts a file or grades. A turn whose record never gets a `done` row is "not graded", not failed.
 * On its own timeout the runner reads the record first too: a tab's timers can stall while the server finishes the turn.
 *
 * One case: `caseId` plays only that case, `times` times (1-5), each play a fresh chat in the same batch.
 *
 * Known limit: it lives in this tab. Closing or reloading it stops the set.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { BenchCheckResult, BenchSet } from "@simplesurface/shared";

import { apiUploadFile } from "@/lib/api";
import { apiGetFileJob, apiGetFileOffer, apiStartFileJob, apiStopFileJob } from "@/lib/api-files";
import { setContentMode } from "@/lib/moe-bench-dock";
import { splitFileSegments } from "@/lib/message-segments";
import { fetchSessionDetail } from "@/lib/sessions-api";

import {
  cancelBenchRun,
  createBenchWorkspace,
  errorLine,
  fetchBenchFixture,
  getBenchSet,
  gradeBenchTurn,
} from "@/lib/moe-bench/bench-api";
import type { BenchTier } from "@/lib/moe-bench/bench-tier";
import { seedCanvas, seedFacts } from "@/lib/moe-bench/case-seed";
import {
  CancelledError,
  FILE_POLL_MS,
  FILE_TIMEOUT_MS,
  SETTLE_MS,
  TURN_TIMEOUT_MS,
  TurnStillRunningError,
  createEvalControl,
  evalWaits,
  jobStep,
  runTurn,
  wait,
  waitForJob,
  waitForRecord,
  type EvalControl,
} from "@/lib/moe-bench/eval-runner";

const stillRunningNote = (timeoutMs: number) =>
  `Not graded: still running after ${Math.round(timeoutMs / 60000)} minutes.`;

/** After a scripted Stop: the pause before the next turn is sent. */
const AFTER_STOP_MS = 3000;

export type TurnStatus =
  | "pending"
  | "running"
  | "filing"
  | "grading"
  | "graded"
  /** The turn was still running when its clock ran out, so nothing was checked. Not a fail. */
  | "not_graded"
  | "error"
  | "skipped";

/** What happened to the file a turn asked for, in a plain line. Shown under the case row. */
export interface FileNote {
  outcome:
    | "making"
    | "done"
    | "failed"
    | "stopped"
    | "no_offer"
    | "refused"
    | "timed_out"
    | "error";
  text: string;
  /** The job and its workspace, once one was started: the Evals tab shows its files from them. */
  jobId?: string;
  workspaceId?: string;
}

/** One graded turn, from the grade response or from a stored result row. */
export interface ResultLine {
  caseId: string;
  turnIndex: number;
  passed: boolean;
  checks: BenchCheckResult[];
  usd: number;
  ms: number;
  /** The tier the turn ran at, when the batch is known to have one. */
  tier?: BenchTier;
  /** The turn's record, so its row opens the run (Steps) and the file job it started. */
  runId?: string;
  roundId?: string;
  workspaceId?: string;
  jobId?: string;
  /** Which play of the case this turn belongs to (1-based), when the case was repeated in the batch. */
  repeat?: number;
  /** How many plays the case has in this batch, when known (the live run knows; stored rows work it out). */
  repeats?: number;
  /**
   * The content the turn ran on: the stored row's gate record (version, drafts or not, the drafted keys); while a set
   * runs, only whether it was sent on the drafts.
   */
  content?: { draft: boolean; version?: number; keys?: string[] } | null;
}

export interface TurnProgress {
  caseId: string;
  /** Which play of the case this is (1-based) and how many there are, when one case is repeated; else absent. */
  repeat?: number;
  repeats?: number;
  caseTitle: string;
  turnIndex: number;
  ask: string;
  status: TurnStatus;
  result?: ResultLine;
  /** Why it failed or was skipped, in a plain line. */
  note?: string;
  /** Only for a turn with `startFile`: the offer, the job and how it ended. */
  file?: FileNote;
}

/** The saved chat read for a card: how often it is tried when it shows none, and the pause between tries. */
const OFFER_READS = 4;
/** How many of the chat's newest cards are looked at for the one still open. */
const OPEN_CARD_LOOKS = 5;

/**
 * The file offered on the turn's message (the one with this round id), or null when Moe offered none. With `latest`
 * (a turn's `startOffer: "latest"`): the newest card shown anywhere in the chat, for a card shown on an earlier turn.
 */
async function offeredFile(workspaceId: string, runId: string, roundId: string, latest = false) {
  const detail = await fetchSessionDetail(workspaceId, runId);
  if (latest) return newestCards(detail)[0] ?? null;
  for (const m of detail.messages) {
    if (m.round_id !== roundId) continue;
    const { offerIds } = splitFileSegments(m.segments);
    if (offerIds.length > 0) return offerIds[offerIds.length - 1]!;
  }
  return null;
}

/** Every card in the chat's saved messages, newest first. */
function newestCards(detail: Awaited<ReturnType<typeof fetchSessionDetail>>): string[] {
  const all: string[] = [];
  for (const m of detail.messages) all.push(...splitFileSegments(m.segments).offerIds);
  return all.reverse();
}

/**
 * The card to start, as the analyst would find it: the one the turn's make_file call placed (it is on the stream); else
 * the one on the turn's saved message, read again a few times (the read can come before the message holds it); else,
 * when the turn made no card of its own, the chat's open one. Moe's identical re-offer makes no new card and the open
 * one stands unchanged (C4b placeOffer), and the stream carries nothing for it. Null: there is no card to start.
 */
async function findOffer(
  ctl: EvalControl,
  args: {
    workspaceId: string;
    runId: string;
    roundId: string;
    latest?: boolean;
    streamOfferIds: readonly string[];
  }
): Promise<{ offerId: string; reopened?: true } | null> {
  const fromStream = args.streamOfferIds[args.streamOfferIds.length - 1];
  if (fromStream) return { offerId: fromStream };

  let read = false;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < OFFER_READS; attempt++) {
    if (attempt > 0) await wait(evalWaits.offerRetryMs, ctl);
    try {
      const offerId = await Promise.race([
        offeredFile(args.workspaceId, args.runId, args.roundId, args.latest),
        ctl.whenCancelled,
      ]);
      read = true;
      if (offerId) return { offerId };
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      lastErr = err;
    }
  }
  if (!read) throw lastErr;

  // The turn made no card of its own: the chat's open card stands, and the analyst presses Start on that one.
  const detail = await Promise.race([
    fetchSessionDetail(args.workspaceId, args.runId),
    ctl.whenCancelled,
  ]);
  for (const offerId of newestCards(detail).slice(0, OPEN_CARD_LOOKS)) {
    const offer = await Promise.race([apiGetFileOffer(offerId), ctl.whenCancelled]);
    if (offer.status === "open") return { offerId, reopened: true };
  }
  return null;
}

/**
 * Starts the file the turn offered and waits until the job leaves "running". It throws only for a cancel: a
 * refusal, a missing offer, a network error or the file clock become a note, and the turn is still graded.
 */
async function makeTheFile(
  ctl: EvalControl,
  args: {
    workspaceId: string;
    runId: string;
    roundId: string;
    answers: Record<string, string>;
    /** Start the newest card of the chat, not only a card on this turn's message. */
    latest?: boolean;
    /** The cards this turn's make_file calls placed, from the stream. */
    streamOfferIds: readonly string[];
    pollMs: number;
    timeoutMs: number;
    onStep: (line: string) => void;
  }
): Promise<FileNote> {
  const stopJob = async (jobId: string): Promise<string> => {
    try {
      await apiStopFileJob(jobId);
      return "";
    } catch (err) {
      return ` ${errorLine(err, "The stop request failed.")}`;
    }
  };

  let jobId: string | null = null;
  try {
    const found = await findOffer(ctl, args);
    if (!found) {
      return { outcome: "no_offer", text: "No offer to start: Moe made none on this turn." };
    }
    const { offerId } = found;
    const reopened = found.reopened
      ? "Started the chat's open card: this turn made no new one."
      : "";

    const starting = apiStartFileJob({
      offerId,
      answers: args.answers,
      onlyPartsWithMaterial: false,
    });
    let started: Awaited<typeof starting>;
    try {
      started = await Promise.race([starting, ctl.whenCancelled]);
    } catch (err) {
      // Cancelled while the start call was in flight: stop the job if it did start.
      if (err instanceof CancelledError) {
        void starting
          .then((r) => (r.ok ? apiStopFileJob(r.job.id) : undefined))
          .catch(() => undefined);
      }
      throw err;
    }
    if (!started.ok) {
      return { outcome: "refused", text: `The file was refused: ${started.message}` };
    }

    jobId = started.job.id;
    if (ctl.current) ctl.current.jobId = jobId;
    const made = { jobId, workspaceId: args.workspaceId };
    const waited = await waitForJob(started.job, {
      pollMs: args.pollMs,
      timeoutMs: args.timeoutMs,
      sleep: (ms) => wait(ms, ctl),
      read: (id) => Promise.race([apiGetFileJob(id), ctl.whenCancelled]),
      onJob: (j) => args.onStep(jobStep(j)),
    });
    if ("timedOut" in waited) {
      const more = await stopJob(jobId);
      return {
        outcome: "timed_out",
        text: `The file job timed out after ${Math.round(args.timeoutMs / 60000)} minutes and was stopped.${more}`,
        ...made,
      };
    }
    if ("error" in waited) {
      const more = await stopJob(jobId);
      return {
        outcome: "error",
        text: `${errorLine(waited.error, "The file job could not be read.")} The job was stopped.${more}`,
        ...made,
      };
    }
    const job = waited.job;

    const head =
      job.status === "done"
        ? `File made${job.units ? `: ${job.units}` : ""}.`
        : `File ${job.status}.`;
    const said = job.resultLine ?? job.endedNote ?? "";
    const cost = job.status === "done" ? `Charged $${job.chargedUsd.toFixed(2)}.` : "";
    return {
      outcome: job.status as FileNote["outcome"],
      text: [reopened, head, said, cost].filter(Boolean).join(" "),
      ...made,
    };
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    const more = jobId ? await stopJob(jobId) : "";
    return {
      outcome: "error",
      text: `${errorLine(err, "The file could not be made.")}${more}`.trim(),
    };
  }
}

export interface RunEvalOptions {
  batchId: string;
  control: EvalControl;
  onUpdate: (turns: TurnProgress[]) => void;
  settleMs?: number;
  timeoutMs?: number;
  /** The tier every turn of this run is sent at; omitted, the turn carries none and the server's default stands. */
  tier?: BenchTier;
  /** How long a started file job may run, and how often it is read. */
  fileTimeoutMs?: number;
  filePollMs?: number;
  /** "draft": every case workspace runs on the admin's drafts, and turns are graded against the draft set. */
  content?: "draft";
  /** Play only this case of the set; omitted, every case plays once. */
  caseId?: string;
  /** With `caseId`: how many times the case is played, each in a fresh chat (1-5). Ignored without `caseId`. */
  times?: number;
}

/** The most a single case may be repeated in one run. */
export const MAX_REPEATS = 5;

/** Runs a whole set, or one case of it `times` times.  Resolves to a plain line when the set had to stop early, else null. */
export async function runEvalSet(set: BenchSet, opts: RunEvalOptions): Promise<string | null> {
  const { batchId, control: ctl } = opts;
  const settleMs = opts.settleMs ?? SETTLE_MS;
  const timeoutMs = opts.timeoutMs ?? TURN_TIMEOUT_MS;
  const fileTimeoutMs = opts.fileTimeoutMs ?? FILE_TIMEOUT_MS;
  const filePollMs = opts.filePollMs ?? FILE_POLL_MS;

  // What plays: every case once, or the one chosen case `times` times. A repeat is a fresh chat, like any case.
  const chosen = opts.caseId ? set.cases.filter((c) => c.id === opts.caseId) : set.cases;
  if (opts.caseId && chosen.length === 0) return `The set has no case "${opts.caseId}".`;
  const times = opts.caseId
    ? Math.min(MAX_REPEATS, Math.max(1, Math.floor(opts.times ?? 1) || 1))
    : 1;
  const plays = chosen.flatMap((c) =>
    Array.from({ length: times }, (_, r) => ({ c, ci: set.cases.indexOf(c), repeat: r + 1 }))
  );
  const labelled = opts.caseId !== undefined && times > 1;

  const turns: TurnProgress[] = plays.flatMap(({ c, repeat }) =>
    c.turns.map((t, turnIndex) => ({
      caseId: c.id,
      caseTitle: c.title,
      turnIndex,
      ask: t.ask,
      status: "pending" as TurnStatus,
      ...(labelled ? { repeat, repeats: times } : {}),
    }))
  );
  const indexOf = (caseId: string, turnIndex: number, repeat = 1) =>
    turns.findIndex(
      (t) => t.caseId === caseId && t.turnIndex === turnIndex && (t.repeat ?? 1) === repeat
    );
  const mark = (i: number, patch: Partial<TurnProgress>) => {
    turns[i] = { ...turns[i]!, ...patch };
    opts.onUpdate([...turns]);
  };
  const skipRest = (note: string) => {
    let changed = false;
    turns.forEach((t, i) => {
      if (t.status === "pending") {
        turns[i] = { ...t, status: "skipped", note };
        changed = true;
      }
    });
    if (changed) opts.onUpdate([...turns]);
  };

  opts.onUpdate([...turns]);

  for (const { c, ci, repeat } of plays) {
    if (ctl.cancelled) break;
    const at = (turnIndex: number) => indexOf(c.id, turnIndex, repeat);

    let workspaceId: string;
    try {
      workspaceId = (
        await Promise.race([
          createBenchWorkspace(`bench ${set.id} ${ci + 1}${labelled ? ` run ${repeat}` : ""}`),
          ctl.whenCancelled,
        ])
      ).id;
    } catch (err) {
      if (err instanceof CancelledError) break;
      const line = errorLine(err, "Could not create the case workspace.");
      c.turns.forEach((_, ti) => mark(at(ti), { status: "error", note: line }));
      // No active organization is the same for every case: stop here.
      if ((err as Error).message === "active_org_required") {
        skipRest("Stopped: no workspace could be created.");
        return line;
      }
      continue;
    }

    // On drafts: this workspace's turns (and what the runner asks after them) run on the admin's drafts.
    if (opts.content === "draft") setContentMode(workspaceId, "draft");

    // H6: a seeded case starts from its canvas (its blocks saved into the fresh workspace) and sends its screen.
    const facts = seedFacts(c.seed);
    try {
      await Promise.race([seedCanvas(workspaceId, c.seed), ctl.whenCancelled]);
    } catch (err) {
      if (err instanceof CancelledError) break;
      const line = errorLine(err, "Could not set up the case's canvas.");
      c.turns.forEach((_, ti) => mark(at(ti), { status: "error", note: line }));
      continue;
    }

    let sessionId: string | undefined;
    for (let ti = 0; ti < c.turns.length; ti++) {
      const i = at(ti);
      if (ctl.cancelled) break;
      mark(i, { status: "running" });
      ctl.current = { workspaceId, runId: sessionId ?? null };

      let runId: string;
      let roundId: string | null;
      let startedAt: number;
      let streamOfferIds: string[];
      const turn = c.turns[ti]!;
      try {
        // A fixture the turn attaches: uploaded to the case workspace and sent with the question.
        let documentIds: string[] | undefined;
        if (turn.attach) {
          const file = await Promise.race([fetchBenchFixture(turn.attach), ctl.whenCancelled]);
          const doc = await Promise.race([apiUploadFile(workspaceId, file), ctl.whenCancelled]);
          documentIds = [doc.id];
        }
        const done = await runTurn(ctl, {
          workspaceId,
          prompt: turn.ask,
          sessionId,
          timeoutMs,
          ...(opts.tier ? { tier: opts.tier } : {}),
          ...(documentIds ? { documentIds } : {}),
          ...(turn.stopAfterMs !== undefined ? { stopAfterMs: turn.stopAfterMs } : {}),
          ...(facts ? { workspace: facts } : {}),
        });
        runId = done.runId;
        roundId = done.roundId;
        startedAt = done.startedAt;
        streamOfferIds = done.offerIds;
        sessionId = runId;
        // After a scripted Stop the server finishes stopping before the next question is sent.
        if (done.stopped) await wait(AFTER_STOP_MS, ctl);
        // Finished: a later cancel has no run to stop. A file job, if the turn starts one, is tracked here.
        ctl.current = c.turns[ti]!.startFile ? { workspaceId, runId: null, jobId: null } : null;
      } catch (err) {
        if (err instanceof CancelledError) {
          mark(i, { status: "skipped", note: "Cancelled." });
          break;
        }
        // The server's record says the turn is still going: nothing was checked, so it is not a fail.
        const unfinished = err instanceof TurnStillRunningError;
        mark(
          i,
          unfinished
            ? { status: "not_graded", note: stillRunningNote(timeoutMs) }
            : { status: "error", note: errorLine(err, "The turn failed.") }
        );
        // The rest of this conversation cannot follow a failed or unfinished turn.
        for (let rest = ti + 1; rest < c.turns.length; rest++) {
          mark(at(rest), {
            status: "skipped",
            note: unfinished ? "An earlier turn did not finish." : "An earlier turn failed.",
          });
        }
        break;
      }

      if (!roundId) {
        mark(i, {
          status: "error",
          note: "The stream carried no round id, so this turn cannot be graded.",
        });
        continue;
      }

      // The stream ends before the turn's record does: the answer check's correction round runs after it, and the
      // `done` row is written last. Nothing is started or graded on half a turn.
      // (A turn stopped on purpose with nothing to check is skipped below, so it is not waited for.)
      const skipGrade = turn.stopAfterMs !== undefined && turn.expect.length === 0;
      try {
        const record = skipGrade
          ? "done"
          : await waitForRecord(ctl, {
              runId,
              roundId,
              startedAt,
              timeoutMs,
            });
        if (record === "running") {
          ctl.current = null;
          void cancelBenchRun(workspaceId, runId).catch(() => undefined);
          mark(i, { status: "not_graded", note: stillRunningNote(timeoutMs) });
          for (let rest = ti + 1; rest < c.turns.length; rest++) {
            mark(at(rest), {
              status: "skipped",
              note: "An earlier turn did not finish.",
            });
          }
          break;
        }
      } catch (err) {
        if (err instanceof CancelledError) {
          mark(i, { status: "skipped", note: "Cancelled." });
          break;
        }
        throw err;
      }

      // The job this turn started, named in the grade request so the grader reads it even when it came from a card
      // shown on an earlier turn.
      let startedJobId: string | undefined;
      if (c.turns[ti]!.startFile) {
        mark(i, { status: "filing", file: { outcome: "making", text: "Making the file…" } });
        try {
          const file = await makeTheFile(ctl, {
            workspaceId,
            runId,
            roundId,
            answers: c.turns[ti]!.fileAnswers ?? {},
            latest: c.turns[ti]!.startOffer === "latest",
            streamOfferIds,
            pollMs: filePollMs,
            timeoutMs: fileTimeoutMs,
            onStep: (line) =>
              mark(i, {
                file: { outcome: "making", text: `Making the file${line ? `: ${line}` : "…"}` },
              }),
          });
          ctl.current = null;
          startedJobId = file.jobId;
          mark(i, { file });
        } catch (err) {
          if (err instanceof CancelledError) {
            mark(i, { status: "skipped", note: "Cancelled while the file was being made." });
            break;
          }
          throw err;
        }
      }

      // A turn stopped on purpose with nothing to check is not graded (it would fail as unfinished).
      if (skipGrade) {
        mark(i, { status: "skipped", note: "Stopped as scripted; not graded." });
        continue;
      }

      mark(i, { status: "grading" });
      try {
        await wait(settleMs, ctl);
        const graded = await Promise.race([
          gradeBenchTurn({
            setId: set.id,
            caseId: c.id,
            turnIndex: ti,
            runId,
            roundId,
            batchId,
            ...(startedJobId ? { jobId: startedJobId } : {}),
            // The grader reads the run's own tier and refuses (409) a request that names another.
            ...(opts.tier ? { tier: opts.tier } : {}),
            ...(opts.content ? { content: opts.content } : {}),
          }),
          ctl.whenCancelled,
        ]);
        mark(i, {
          status: "graded",
          result: {
            caseId: c.id,
            turnIndex: ti,
            ...(labelled ? { repeat, repeats: times } : {}),
            passed: graded.passed,
            checks: graded.checks,
            usd: graded.usd,
            ms: graded.ms,
            tier: graded.tier,
            runId,
            roundId,
            workspaceId,
            ...(startedJobId ? { jobId: startedJobId } : {}),
            ...(opts.content === "draft" ? { content: { draft: true } } : {}),
          },
        });
      } catch (err) {
        if (err instanceof CancelledError) {
          mark(i, { status: "skipped", note: "Cancelled before it was graded." });
          break;
        }
        const line = errorLine(err, "Grading failed.");
        mark(i, { status: "error", note: line });
        if ((err as Error).message === "trace_off") {
          skipRest("Stopped: the turn record is off.");
          return line;
        }
      }
    }
    if (opts.content === "draft") setContentMode(workspaceId, null);
  }

  if (ctl.cancelled) {
    skipRest("Cancelled.");
    return "Cancelled. The rest of the set was skipped.";
  }
  return null;
}

export interface EvalRunnerState {
  running: boolean;
  batchId: string | null;
  setId: string | null;
  /** The tier this run was started at (null: none was picked). */
  tier: BenchTier | null;
  turns: TurnProgress[];
  /** Why the set stopped early, or a failed stop request, in a plain line. */
  note: string | null;
}

const IDLE: EvalRunnerState = {
  running: false,
  batchId: null,
  setId: null,
  tier: null,
  turns: [],
  note: null,
};

export function useEvalRunner(onFinished?: (setId: string, batchId: string) => void) {
  const [state, setState] = useState<EvalRunnerState>(IDLE);
  const controlRef = useRef<EvalControl | null>(null);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  // Closing or reloading the tab stops the set: say so before it happens.
  useEffect(() => {
    if (!state.running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state.running]);

  useEffect(
    () => () => {
      void controlRef.current?.cancel();
    },
    []
  );

  const start = useCallback(
    async (
      setId: string,
      opts: { tier?: BenchTier; content?: "draft"; caseId?: string; times?: number } = {}
    ) => {
      if (controlRef.current && !controlRef.current.cancelled) return;
      const batchId = crypto.randomUUID();
      const tier = opts.tier ?? null;
      setState({ running: true, batchId, setId, tier, turns: [], note: null });

      let set: BenchSet;
      try {
        set = await getBenchSet(setId, opts.content);
      } catch (err) {
        setState({ ...IDLE, note: errorLine(err, "Could not load the set.") });
        return;
      }

      const control = createEvalControl();
      controlRef.current = control;
      let note: string | null = null;
      try {
        note = await runEvalSet(set, {
          batchId,
          control,
          ...(tier ? { tier } : {}),
          ...(opts.content ? { content: opts.content } : {}),
          ...(opts.caseId ? { caseId: opts.caseId, times: opts.times ?? 1 } : {}),
          onUpdate: (turns) => setState((s) => ({ ...s, turns })),
        });
      } catch (err) {
        note = errorLine(err, "The set stopped unexpectedly.");
      }
      controlRef.current = null;
      setState((s) => ({ ...s, running: false, note: s.note ?? note }));
      onFinishedRef.current?.(setId, batchId);
    },
    []
  );

  const cancel = useCallback(async () => {
    const line = await controlRef.current?.cancel();
    if (line) setState((s) => ({ ...s, note: line }));
  }, []);

  return { state, start, cancel };
}
