"use client";

/**
 * Draft against live: the content store's eval, driven from this tab on the eval runner's turn loop
 * (use-eval-runner.ts `runTurn`).
 *
 *   POST …/evals {sourceChatId, n, capUsd, mode}       → the plan: recorded turns picked by the server
 *   per plan item, per arm (draft, and live when mode = both):
 *     POST /workspaces "bench eval <id8> <arm> <i>"; its marker set to draft for the draft arm only
 *     runMoe each user message in turn (the item's tier); after each graded turn, settle and
 *     POST …/evals/:id/turns {arm, item, turn, runId, roundId} → {spentUsd, stop}
 *   GET …/evals/:id, polled while it runs              → pass counts per arm, replies for the diff
 *
 * The plan and results live on the server, so a reload resumes: the eval id is remembered in this browser, and an
 * (item, arm) with an ungraded turn is run again from its first message in a fresh workspace. Closing the tab stops
 * it, as it stops a set; the server marks it capped once the spend reaches the cap.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { EvalResponse, StartEvalBody } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { EVAL_COPY, isCancel, runContentEval, ungraded } from "@/lib/moe-bench/content-eval";
import { getContentEval, startContentEval, stopContentEval } from "@/lib/moe-bench/content-api";
import { createEvalControl, type EvalControl } from "@/lib/moe-bench/eval-runner";

export const EVAL_POLL_MS = 4000;
export const EVAL_STORE_KEY = "moe-bench-content-eval";
export const EVAL_DEFAULTS = { n: 5, capUsd: 1, mode: "both" as const };

type Saved = { id: string };

function readSaved(): Saved | null {
  try {
    const raw = window.localStorage.getItem(EVAL_STORE_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
    return v && typeof v.id === "string" ? { id: v.id } : null;
  } catch {
    return null;
  }
}

function writeSaved(v: Saved | null): void {
  try {
    if (v) window.localStorage.setItem(EVAL_STORE_KEY, JSON.stringify(v));
    else window.localStorage.removeItem(EVAL_STORE_KEY);
  } catch {
    // Blocked storage: the eval still runs; a reload just won't resume it.
  }
}

export interface ContentEvalState {
  /** The eval on screen (started here, or resumed after a reload). */
  eval: EvalResponse | null;
  running: boolean;
  progress: string | null;
  note: string | null;
}

const IDLE: ContentEvalState = { eval: null, running: false, progress: null, note: null };

export function useContentEval(enabled = true) {
  const [state, setState] = useState<ContentEvalState>(IDLE);
  const control = useRef<EvalControl | null>(null);

  const read = useCallback(async (id: string) => {
    const ev = await getContentEval(id);
    setState((s) => ({ ...s, eval: ev }));
    return ev;
  }, []);

  const drive = useCallback(
    async (ev: EvalResponse) => {
      if (control.current && !control.current.cancelled) return;
      const ctl = createEvalControl();
      control.current = ctl;
      setState((s) => ({ ...s, eval: ev, running: true, note: null }));
      let note: string | null = null;
      let cancelled = false;
      try {
        const out = await runContentEval(ev, {
          control: ctl,
          onProgress: (line) => setState((s) => ({ ...s, progress: line })),
          onTurnPosted: () => void read(ev.id).catch(() => undefined),
        });
        note = out === "server_stop" ? null : out;
      } catch (err) {
        cancelled = isCancel(err);
        note = cancelled ? EVAL_COPY.stopped : errorLine(err, "The eval stopped unexpectedly.");
      }
      control.current = null;
      let last = await read(ev.id).catch(() => null);
      // An eval that ended here with turns ungraded (an error, a skipped turn) is stopped on the server, so a reload
      // does not drive it again; a cancel has already said stop. Only a closed tab leaves it running, to resume.
      if (last?.status === "running" && !cancelled) {
        await stopContentEval(ev.id).catch(() => undefined);
        last = await read(ev.id).catch(() => last);
        note = note ?? EVAL_COPY.ended;
      }
      if (last?.status === "capped") note = EVAL_COPY.capped;
      if (last?.status === "failed" || last?.summary.invalid) note = EVAL_COPY.invalid;
      setState((s) => ({ ...s, running: false, progress: null, note }));
    },
    [read]
  );

  // A reload resumes the eval this browser started, at its first ungraded turn.
  useEffect(() => {
    if (!enabled) return;
    const saved = readSaved();
    if (!saved) return;
    let gone = false;
    getContentEval(saved.id)
      .then((ev) => {
        if (gone) return;
        setState((s) => ({ ...s, eval: ev }));
        if (ev.status === "running" && ungraded(ev).length > 0) void drive(ev);
      })
      .catch(() => writeSaved(null));
    return () => {
      gone = true;
    };
  }, [enabled, drive]);

  // Polled while it runs (the server's counts and spend), and once more when it ends.
  const evalId = state.eval?.id ?? null;
  useEffect(() => {
    if (!state.running || !evalId) return;
    const t = setInterval(() => void read(evalId).catch(() => undefined), EVAL_POLL_MS);
    return () => clearInterval(t);
  }, [state.running, evalId, read]);

  // Closing or reloading the tab stops it (a reload resumes): say so before it happens.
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
      void control.current?.cancel();
    },
    []
  );

  const start = useCallback(
    async (body: StartEvalBody) => {
      setState({ ...IDLE, running: true });
      try {
        const { id } = await startContentEval(body);
        writeSaved({ id });
        const ev = await getContentEval(id);
        await drive(ev);
      } catch (err) {
        setState({ ...IDLE, note: errorLine(err, "Could not start the eval.") });
      }
    },
    [drive]
  );

  const stop = useCallback(async () => {
    const id = state.eval?.id;
    const line = await control.current?.cancel();
    if (id) await stopContentEval(id).catch(() => undefined);
    setState((s) => ({ ...s, note: line ?? EVAL_COPY.stopped }));
  }, [state.eval?.id]);

  const clear = useCallback(() => {
    writeSaved(null);
    setState(IDLE);
  }, []);

  return { state, start, stop, clear };
}

export type ContentEval = ReturnType<typeof useContentEval>;
