"use client";

/**
 * Draft against live: the content store's eval, driven from this tab on the Bench's turn loop (eval-runner.ts
 * `runTurn`). Per plan item and arm (draft, and live when mode = both): a fresh "bench eval <id8> <arm> <i>"
 * workspace, its marker set to draft for the draft arm only; each user message run in turn at the item's tier; after
 * each graded turn, settle and POST …/evals/:id/turns {arm, item, turn, runId, roundId} → {spentUsd, stop}.
 */

import { evalWorkspaceName, type EvalResponse } from "@simplesurface/shared";

import { setContentMode } from "@/lib/moe-bench-dock";

import { createBenchWorkspace } from "./bench-api";
import { tierOf } from "./bench-tier";
import { postEvalTurn } from "./content-api";
import { SETTLE_MS, TURN_TIMEOUT_MS, runTurn, wait, type EvalControl } from "./eval-runner";

export const EVAL_COPY = {
  stopped: "Stopped.",
  capped: "The spend cap was reached; the eval stopped there.",
  invalid: "Draft not applied · eval invalid",
  noRound:
    "A turn finished without a round id, so it could not be graded; the eval went on without it.",
  ended: "The eval ended before every turn was graded; it is marked stopped.",
  progress: (item: number, arm: string, turn: number) =>
    `Item ${item + 1} · ${arm} · turn ${turn + 1}`,
} as const;

/** The (item, arm, turn)s not graded yet, in plan order: what a run (or a resume) still has to do. */
export function ungraded(ev: Pick<EvalResponse, "plan" | "results" | "mode">) {
  const arms: ("draft" | "live")[] = ev.mode === "both" ? ["draft", "live"] : ["draft"];
  const done = new Set(ev.results.map((r) => `${r.arm}/${r.item}/${r.turn}`));
  const out: { item: number; arm: "draft" | "live"; turns: number[] }[] = [];
  ev.plan.forEach((p, item) => {
    for (const arm of arms) {
      const turns = p.gradeTurns.filter((t) => !done.has(`${arm}/${item}/${t}`));
      if (turns.length) out.push({ item, arm, turns });
    }
  });
  return out;
}

export const isCancel = (err: unknown) =>
  (err as { name?: string } | null)?.name === "CancelledError";

/**
 * Runs the ungraded part of an eval. Resolves to "server_stop" when the server said stop (every turn graded, or the
 * cap reached: the eval's status says which), to a plain line for a turn it had to skip, else null.
 */
export async function runContentEval(
  ev: EvalResponse,
  o: {
    control: EvalControl;
    onProgress: (line: string) => void;
    onTurnPosted: () => void;
  }
): Promise<string | null> {
  let skipped: string | null = null;
  for (const todo of ungraded(ev)) {
    const item = ev.plan[todo.item]!;
    const last = Math.max(...todo.turns);
    // The server reads the arm from this name (evalWorkspaceName): a live arm never gets drafts.
    const ws = await createBenchWorkspace(evalWorkspaceName(ev.id, todo.arm, todo.item));
    // The draft arm's turns (and anything they start) say content: "draft"; the live arm's never do.
    setContentMode(ws.id, todo.arm === "draft" ? "draft" : "live");
    try {
      let session: string | undefined;
      for (let t = 0; t <= last; t += 1) {
        if (o.control.cancelled) return EVAL_COPY.stopped;
        o.onProgress(EVAL_COPY.progress(todo.item, todo.arm, t));
        o.control.current = { workspaceId: ws.id, runId: session ?? null };
        const tier = tierOf(item.tier);
        const r = await runTurn(o.control, {
          workspaceId: ws.id,
          prompt: item.messages[t] ?? "",
          ...(session ? { sessionId: session } : {}),
          timeoutMs: TURN_TIMEOUT_MS,
          ...(tier ? { tier } : {}),
        });
        session = r.runId;
        if (!todo.turns.includes(t)) continue;
        await wait(SETTLE_MS, o.control);
        if (!r.roundId) {
          skipped = EVAL_COPY.noRound;
          continue;
        }
        const res = await postEvalTurn(ev.id, {
          arm: todo.arm,
          item: todo.item,
          turn: t,
          runId: r.runId,
          roundId: r.roundId,
        });
        o.onTurnPosted();
        if (res.stop) return "server_stop";
      }
    } finally {
      setContentMode(ws.id, null);
      o.control.current = null;
    }
  }
  return skipped;
}
