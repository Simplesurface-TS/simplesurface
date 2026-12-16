/**
 * Draft evals for workflows (scope B3, kept small): run the admin's DRAFT of a workflow (and every other draft it reads:
 * library skills, settings, copy, models) against a few cases, next to LIVE, and report what each arm did: the step
 * that failed and why, each step's status and items, what it would have handed off, and the cost draft against live.
 * The content store's own pieces do the work: the admin's draft scope and the live scope (moe-content/scope.ts), the
 * runner, and the draft/live cost comparison (shared evalCostDiff). Nothing is written anywhere: hand-offs go to a dry
 * writers bag that says what it would have made. A job runs its Gate through (no Start card in an eval).
 */
import {
  evalCostDiff,
  type EvalCostDiff,
  type EvalPlanItem,
  type WorkflowRunState,
} from "@simplesurface/shared";
import type { Tier } from "../moe-next/models.js";
import { dynamicValue, liveScope, withContentScope } from "../moe-content/store.js";
import type { ContentScope } from "../moe-content/store.js";
import type { RunPlace, Writers } from "./catalogue/handoffs.js";
import { runWorkflow, type RunOutcome } from "./runner.js";
import { wfSetting } from "./keys.js";

export type WorkflowEvalArm = {
  status: RunOutcome["status"] | "missing";
  failedStep: string | null;
  error: string | null;
  usd: number;
  /** What it handed off (Moe's text, or what a writer would have made), clipped. */
  result: string | null;
  steps: {
    id: string;
    block: string;
    status: string;
    usd: number;
    done?: number;
    failed?: number;
    total?: number;
  }[];
};

export type WorkflowEvalCase = { input: unknown; draft: WorkflowEvalArm; live: WorkflowEvalArm };

export type WorkflowEvalReport = {
  workflowId: string;
  tier: Tier;
  cases: WorkflowEvalCase[];
  cost: EvalCostDiff;
  capUsd: number;
};

/** A writers bag that writes nothing and says what it would have made. */
const DRY: Writers = {
  newDocument: async (title, markdown) => ({
    documentId: "dry-run",
    title: `${title} (eval: not made; ${markdown.length} characters)`,
  }),
  intoChatDocument: async (markdown) => ({
    line: `Eval: would put ${markdown.length} characters into the chat's document.`,
  }),
  canvas: async (title) => ({ line: `Eval: would place "${title}" on the canvas.` }),
  offerFile: async (format) => ({ line: `Eval: would offer a ${format.toUpperCase()} file.` }),
};
const DRY_PLACE: RunPlace = { userId: "eval", workspaceId: "eval", threadId: "eval", writers: DRY };

const clip = (s: string, n = 2_000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function summary(state: WorkflowRunState): WorkflowEvalArm["steps"] {
  return Object.values(state.steps).map((r) => ({
    id: r.id,
    block: r.block,
    status: r.status,
    usd: r.usd,
    ...(r.items
      ? {
          done: r.items.filter((i) => i.status === "done").length,
          failed: r.items.filter((i) => i.status === "failed").length,
          total: r.items.length,
        }
      : {}),
  }));
}

/** One arm on one case, in `scope`: a job runs its offer phase, then on through its Gate. */
async function arm(
  scope: ContentScope,
  workflowId: string,
  input: unknown,
  tier: Tier,
  capUsd: number,
  signal: AbortSignal
): Promise<WorkflowEvalArm> {
  return withContentScope(scope, async () => {
    const definition = dynamicValue(`workflow:${workflowId}`);
    if (definition === null)
      return {
        status: "missing",
        failedStep: null,
        error: "no such workflow here",
        usd: 0,
        result: null,
        steps: [],
      };
    const base = { workflowId, definition, input, tier, signal, place: DRY_PLACE };
    let out = await runWorkflow({
      ...base,
      phase: "offer",
      capUsd: Math.min(capUsd, wfSetting("planning_cap_cents") / 100),
    });
    if (out.status === "waiting")
      out = await runWorkflow({
        ...base,
        phase: "run",
        state: out.state,
        capUsd: Math.min(capUsd, Math.max(out.state.offer?.capUsd ?? 0, out.state.spentUsd)),
      });
    return {
      status: out.status,
      failedStep: out.failedStep ?? null,
      error: out.error ?? null,
      usd: out.state.spentUsd,
      result: out.result ? clip(out.result.text) : null,
      steps: summary(out.state),
    };
  });
}

/**
 * Runs the admin's draft and live of `workflowId` on each case (in order, one at a time: an eval is small), each arm of
 * each case held to its share of `capUsd`.
 */
export async function evalWorkflowDraft(o: {
  workflowId: string;
  cases: unknown[];
  tier: Tier;
  capUsd: number;
  draft: ContentScope;
  live?: ContentScope;
  signal?: AbortSignal;
}): Promise<WorkflowEvalReport> {
  const signal = o.signal ?? new AbortController().signal;
  const share = o.capUsd / Math.max(1, o.cases.length * 2);
  const live = o.live ?? liveScope();
  const cases: WorkflowEvalCase[] = [];
  for (const input of o.cases) {
    const draft = await arm(o.draft, o.workflowId, input, o.tier, share, signal);
    const liveArm = await arm(live, o.workflowId, input, o.tier, share, signal);
    cases.push({ input, draft, live: liveArm });
  }
  // The content store's draft/live cost comparison, one graded "turn" per case.
  const plan: EvalPlanItem[] = cases.map(() => ({
    sourceRunId: "",
    tier: o.tier,
    messages: [],
    gradeTurns: [0],
    recorded: {},
  }));
  const cost = evalCostDiff(
    "both",
    plan,
    cases.flatMap((c, item) => [
      { arm: "draft" as const, item, turn: 0, usd: c.draft.usd },
      { arm: "live" as const, item, turn: 0, usd: c.live.usd },
    ])
  );
  return { workflowId: o.workflowId, tier: o.tier, cases, cost, capUsd: o.capUsd };
}
