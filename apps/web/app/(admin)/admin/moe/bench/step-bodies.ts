"use client";

/**
 * A row's bodies (its prompt, reply and tool result), read on demand. The polled reads leave them out and say only how
 * big each is (`TraceStep.bodies`); the row's full record is read once, when the row or the inspector opens it, from
 * GET /admin/moe/bench/runs/:runId/steps/:seq, and kept per row for the visit (a row does not change after it lands).
 */

import { useEffect, useState } from "react";
import type { TraceStep } from "@simplesurface/shared";

import { NOT_A_BENCH_CHAT, errorLine, getBenchStep } from "@/lib/moe-bench/bench-api";

/** Where a row lives: its chat (moe_runs id) and its record's round (a turn's round, a job's id, …). */
export type StepSource = { runId: string; roundId: string };

const cache = new Map<string, Promise<TraceStep>>();
const keyOf = (src: StepSource, seq: number) => `${src.runId}|${src.roundId}|${seq}`;

/** The row whole, read once per row (a failed read is forgotten, so opening again asks again). */
export function wholeStep(src: StepSource, seq: number): Promise<TraceStep> {
  const key = keyOf(src, seq);
  let p = cache.get(key);
  if (!p) {
    p = getBenchStep(src.runId, src.roundId, seq);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

/** For tests: forget every row read. */
export function clearStepBodies(): void {
  cache.clear();
}

/** True when the served row left a body out (sizes only) that the one-row read would fill in. */
export function bodiesLeftOut(
  step: Pick<TraceStep, "bodies" | "prompt" | "reply" | "toolResult">
): boolean {
  const b = step.bodies;
  if (!b) return false;
  return (
    (!!b.prompt && !step.prompt) ||
    (!!b.reply && !step.reply) ||
    (!!b.toolResult && (step.toolResult === undefined || step.toolResult === null))
  );
}

/** The row whole once `open` is true; null until then (or while it loads), with a plain error when it cannot be. */
export function useWholeStep(
  src: StepSource | null,
  seq: number | null,
  open: boolean
): { step: TraceStep | null; error: string | null } {
  const [state, setState] = useState<{ step: TraceStep | null; error: string | null }>({
    step: null,
    error: null,
  });
  const runId = src?.runId ?? null;
  const roundId = src?.roundId ?? null;
  useEffect(() => {
    if (!open || !runId || !roundId || seq === null) return;
    let live = true;
    wholeStep({ runId, roundId }, seq)
      .then((step) => live && setState({ step, error: null }))
      .catch((err: unknown) => {
        if (!live) return;
        setState({
          step: null,
          error:
            (err as { status?: number } | null)?.status === 404
              ? NOT_A_BENCH_CHAT
              : errorLine(err, "Could not read this row whole."),
        });
      });
    return () => {
      live = false;
    };
  }, [open, runId, roundId, seq]);
  return state;
}
