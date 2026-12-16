"use client";

/**
 * "Run again with my drafts" on Check a run (B4): the content store's eval in `vs_recording` mode on this exact round
 * (POST …/content/evals {sourceChatId, roundId, n: 1, capUsd}), driven from this tab on the eval runner's turn loop
 * (lib/moe-bench/content-eval.ts `runContentEval`): the chat's messages up to this turn are sent again in a fresh
 * "bench eval …" workspace that runs on your drafts, and the answer is set beside the one the analyst saw.
 *
 * It runs only on the button: it costs model money, so the cost shows before (this run's own, and the cap) and after.
 * The research runs again, fresh: the sources are not the recorded ones, so the copy says so (R13). No file is made:
 * file jobs start only from their Start button, so there are no slide rows to compare.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { EvalResponse } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { getContentEval, startContentEval, stopContentEval } from "@/lib/moe-bench/content-api";

import { runContentEval } from "@/lib/moe-bench/content-eval";
import { SETTLE_MS, createEvalControl, type EvalControl } from "@/lib/moe-bench/eval-runner";
import { BenchMarkdown } from "@/lib/moe-bench/thread";
import { btnClass, caps } from "./bench-next-ui";
import { costWords, durationWords } from "./runs-data";
import type { Run } from "./types";

const AGAIN_COPY = {
  button: "Run again with my drafts",
  title: "Run again with your drafts",
  what: "Same ask, fresh research, on your drafts. Live is the run as recorded.",
  noDrafts: "You have no drafts to run it on.",
  before: (usd: number, cap: number) =>
    `This run cost ${costWords(usd)}. The replay stops at ${costWords(cap)}.`,
  where: "Runs in a bench workspace of its own; nobody else sees it.",
  running: "Running on your drafts…",
  stop: "Stop",
  live: "Live (as recorded)",
  mine: "Your drafts",
  reply: "Reply",
  cost: "Cost",
  time: "Time",
  about: (ms: number) => `about ${durationWords(ms)}`,
  notRun: "Not run",
  invalid:
    "Your drafts were not applied to the replay, so it compares live with live. Nothing here says what your drafts do.",
  capped: "The replay reached its spend cap and stopped.",
  stopped: "Stopped.",
} as const;

/** The replay's cap: three times this run's cost, at least $1, at most $20 (the eval route's range). */
const capFor = (usd: number): number =>
  Math.min(20, Math.max(1, Math.ceil((Number.isFinite(usd) ? usd : 0) * 3)));

type Again =
  | { status: "idle" }
  | { status: "running"; progress: string | null }
  | { status: "done"; ev: EvalResponse; ms: number | null; note: string | null }
  | { status: "error"; message: string };

/** One replay at a time, for the run it was asked on. */
export function useRunAgain() {
  const [state, setState] = useState<{ runId: string; v: Again } | null>(null);
  const control = useRef<EvalControl | null>(null);
  const evalId = useRef<string | null>(null);

  useEffect(
    () => () => {
      void control.current?.cancel();
    },
    []
  );

  const start = useCallback(async (run: Run) => {
    if (control.current) return;
    const ctl = createEvalControl();
    control.current = ctl;
    const set = (v: Again) => setState({ runId: run.id, v });
    set({ status: "running", progress: null });
    let note: string | null = null;
    let gradedStart = 0;
    let gradedEnd = 0;
    try {
      const { id } = await startContentEval({
        sourceChatId: run.runId,
        roundId: run.id,
        n: 1,
        capUsd: capFor(run.usd),
        mode: "vs_recording",
      });
      evalId.current = id;
      const ev = await getContentEval(id);
      const out = await runContentEval(ev, {
        control: ctl,
        // The graded turn is the last one sent: its clock starts at the last progress line.
        onProgress: (line) => {
          gradedStart = Date.now();
          set({ status: "running", progress: line });
        },
        onTurnPosted: () => {
          gradedEnd = Date.now();
        },
      });
      note = out === "server_stop" ? null : out;
      let last = await getContentEval(id);
      if (last.status === "running") {
        await stopContentEval(id).catch(() => undefined);
        last = await getContentEval(id).catch(() => last);
      }
      if (last.status === "capped") note = AGAIN_COPY.capped;
      const ms = gradedEnd > gradedStart ? Math.max(0, gradedEnd - gradedStart - SETTLE_MS) : null;
      set({ status: "done", ev: last, ms, note });
    } catch (err) {
      const cancelled = (err as { name?: string } | null)?.name === "CancelledError";
      if (cancelled && evalId.current) {
        const last = await getContentEval(evalId.current).catch(() => null);
        if (last) set({ status: "done", ev: last, ms: null, note: AGAIN_COPY.stopped });
        else set({ status: "error", message: AGAIN_COPY.stopped });
      } else set({ status: "error", message: errorLine(err, "Could not run it again.") });
    } finally {
      control.current = null;
      evalId.current = null;
    }
  }, []);

  const stop = useCallback(async () => {
    const id = evalId.current;
    await control.current?.cancel();
    if (id) await stopContentEval(id).catch(() => undefined);
  }, []);

  return {
    /** The replay of `runId`, or idle. */
    of: (runId: string): Again => (state?.runId === runId ? state.v : { status: "idle" }),
    /** A replay is running (of any run): one at a time. */
    busy: state?.v.status === "running",
    start,
    stop,
  };
}

type RunAgainState = ReturnType<typeof useRunAgain>;

/** The right column's button and the line under it. */
export function RunAgainButton(props: { run: Run; again: RunAgainState; myDrafts: string[] }) {
  const { run, again, myDrafts } = props;
  const busy = again.busy;
  return (
    <>
      <button
        type="button"
        className={btnClass({ primary: true, tall: true, block: true })}
        disabled={busy || myDrafts.length === 0 || run.running}
        onClick={() => void again.start(run)}
      >
        {AGAIN_COPY.button}
      </button>
      <div className="mt-1.5 text-[12px] text-ink-medium">
        {myDrafts.length === 0 ? (
          AGAIN_COPY.noDrafts
        ) : (
          <>
            Your {myDrafts.length} {myDrafts.length === 1 ? "draft" : "drafts"}:{" "}
            {myDrafts.join(", ")}. {AGAIN_COPY.before(run.usd, capFor(run.usd))} {AGAIN_COPY.where}
          </>
        )}
      </div>
    </>
  );
}

/** The comparison, under the run: live as recorded against your drafts, reply, cost and time. */
export function RunAgainPanel({ run, again }: { run: Run; again: RunAgainState }) {
  const state = again.of(run.id);
  if (state.status === "idle") return null;
  const row =
    "grid grid-cols-[90px_1fr_1fr] items-start gap-2.5 border-t border-paper-sand px-3 py-2";
  let body: React.ReactNode;
  if (state.status === "running")
    body = (
      <div className="flex items-center gap-3 border-t border-paper-sand px-3 py-2 text-[12px]">
        <span>{state.progress ?? AGAIN_COPY.running}</span>
        <span className="flex-1" />
        <button type="button" className={btnClass({ sm: true })} onClick={() => void again.stop()}>
          {AGAIN_COPY.stop}
        </button>
      </div>
    );
  else if (state.status === "error")
    body = (
      <p className="m-0 border-t border-paper-sand px-3 py-2 text-[12px] text-[var(--bn-bad-ink)]">
        {state.message}
      </p>
    );
  else {
    const { ev } = state;
    const plan = ev.plan[0];
    const turn = plan?.gradeTurns[0] ?? 0;
    const recorded = plan?.recorded[String(turn)];
    const mine = ev.results.find((r) => r.arm === "draft" && r.turn === turn);
    const cost = ev.summary.cost;
    const liveUsd = cost?.turns[0]?.live ?? recorded?.usd ?? run.usd;
    const mineUsd = cost?.turns[0]?.draft ?? mine?.usd ?? null;
    body = (
      <>
        <div className={row}>
          <span />
          <span className={caps}>{AGAIN_COPY.live}</span>
          <span className={caps}>{AGAIN_COPY.mine}</span>
        </div>
        <div className={row}>
          <span className="font-semibold text-ink-dark">{AGAIN_COPY.reply}</span>
          <div className="min-w-0">
            <BenchMarkdown>{recorded?.reply ?? ""}</BenchMarkdown>
          </div>
          <div className="min-w-0">
            {mine ? <BenchMarkdown>{mine.reply}</BenchMarkdown> : AGAIN_COPY.notRun}
          </div>
        </div>
        <div className={row}>
          <span className="font-semibold text-ink-dark">{AGAIN_COPY.cost}</span>
          <span>{costWords(liveUsd)}</span>
          <span>{mineUsd === null ? AGAIN_COPY.notRun : costWords(mineUsd)}</span>
        </div>
        <div className={row}>
          <span className="font-semibold text-ink-dark">{AGAIN_COPY.time}</span>
          <span>{run.duration}</span>
          <span>{state.ms === null ? "–" : AGAIN_COPY.about(state.ms)}</span>
        </div>
        {ev.summary.invalid || ev.status === "failed" ? (
          <div className="border-t border-paper-sand px-3 py-2 text-[12px] font-semibold text-[var(--bn-bad-ink)]">
            {AGAIN_COPY.invalid}
          </div>
        ) : null}
        {state.note ? (
          <div className="border-t border-paper-sand px-3 py-2 text-[12px] text-ink-medium">
            {state.note}
          </div>
        ) : null}
      </>
    );
  }
  return (
    <div
      className="mt-[14px] overflow-hidden rounded-lg border border-accent-amber-muted bg-[var(--bn-field)]"
      aria-label={AGAIN_COPY.title}
      role="region"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 bg-accent-amber/16 px-3 py-2">
        <b>{AGAIN_COPY.title}</b>
        <span className="text-[12px] text-ink-medium">{AGAIN_COPY.what}</span>
      </div>
      {body}
    </div>
  );
}
